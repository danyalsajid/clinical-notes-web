# Deploying to Google Cloud Run (free tier)

What runs where:

| Part | Where | Cost |
|---|---|---|
| Web app (server.js) | **Cloud Run** | Free tier: 2M requests/month, scales to zero |
| Database (Postgres + pgvector) | **Neon** | Free tier |
| AI answers ("Ask about this patient") | **Gemini API** (`gemini-3.5-flash-lite`) | Free tier key from Google AI Studio |
| Generating notes (generate-note.js, Presidio, Ollama) | **Your Mac**, as before | Free |

Only the pseudonymised `notes/*.json` files go into the cloud. `keys/` never leaves your Mac (`.dockerignore` blocks it).

> **Fictional data only.** Gemini's free tier may use prompts to improve Google's models. Real patient data would need a paid, properly governed setup.

---

## 0. One-time tools

```sh
brew install --cask google-cloud-sdk     # gives you the `gcloud` command
gcloud auth login
```

## 1. Create the GCP project

```sh
gcloud projects create clinical-notes-demo-123     # pick your own unique id
gcloud config set project clinical-notes-demo-123
gcloud config set run/region europe-west1          # a "tier 1" region, where the free tier applies
```

1. In the console, **Billing**: link a billing account. This is required even for free usage.
2. In **Billing → Budgets & alerts**, create a **$1 budget** with email alerts, so any charge gets your attention straight away.
3. Turn on the services:

```sh
gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com
```

## 2. Create the database on Neon

1. Sign up at neon.tech and create a project. Pick a European region to be near `europe-west1`.
2. Copy the connection string. It looks like
   `postgres://user:pass@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`.
   You don't need to set up anything else: `db.js` runs `CREATE EXTENSION vector` and creates the table itself.

## 3. Get a Gemini API key

Go to aistudio.google.com, choose **Get API key**, and create a key.

## 4. Store the secrets in Secret Manager

Secrets are kept out of your code and out of the image. Cloud Run receives them as environment variables.

```sh
printf '%s' 'postgres://...neon...?sslmode=require' | gcloud secrets create DATABASE_URL --data-file=-
printf '%s' 'your-gemini-key'                     | gcloud secrets create GEMINI_API_KEY --data-file=-
printf '%s' 'choose-a-strong-password'            | gcloud secrets create APP_PASSWORD --data-file=-

# Allow Cloud Run (it runs as the default compute service account) to read them
PROJECT_NUMBER=$(gcloud projects describe $(gcloud config get project) --format='value(projectNumber)')
gcloud projects add-iam-policy-binding $(gcloud config get project) \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor
```

## 5. Test against the cloud services from your Mac first (optional, recommended)

```sh
DATABASE_URL='postgres://...neon...' node index-notes.js        # load the notes into Neon
DATABASE_URL='postgres://...neon...' GEMINI_API_KEY='...' node server.js
```

Open http://localhost:3000, choose a consultation, and ask a question. The answer should include citations like `(2026-10-14, line 5)`.

You can also run `node evaluate.js` with the same two variables set, and compare its score with your llama3.2:1b results in `eval-results/`.

## 6. Deploy the web app

Run this from the project folder:

```sh
gcloud run deploy clinical-notes --source . \
  --memory 1Gi --max-instances 1 \
  --allow-unauthenticated \
  --set-secrets DATABASE_URL=DATABASE_URL:latest,GEMINI_API_KEY=GEMINI_API_KEY:latest,APP_PASSWORD=APP_PASSWORD:latest
```

What happens:
1. `--source .` uploads the folder. **Cloud Build** builds it with the Dockerfile.
2. The image is stored in **Artifact Registry** (repository `cloud-run-source-deploy`).
3. **Cloud Run** starts it and prints a URL like `https://clinical-notes-xxxx.a.run.app`.

`--allow-unauthenticated` means anyone can *reach* the URL. The app's own login (APP_PASSWORD, user `clinician`) keeps them out. `--max-instances 1` stops the app from scaling up beyond the free tier.

## 7. Load the notes into the database (Cloud Run Job)

A job is a container that runs once and stops. It uses the same image as the app:

```sh
IMAGE=$(gcloud run services describe clinical-notes --format='value(spec.template.spec.containers[0].image)')
gcloud run jobs deploy index-notes --image "$IMAGE" --memory 1Gi \
  --command node --args index-notes.js \
  --set-secrets DATABASE_URL=DATABASE_URL:latest
gcloud run jobs execute index-notes --wait
```

If you already ran step 5, the notes are loaded. Running the job again is safe because it replaces the old rows.

## 8. Check it

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://YOUR-URL/api/consults            # 401
curl -s -u clinician:YOUR-PASSWORD https://YOUR-URL/api/consults                  # list of consults
```

Open the URL in a browser, log in, and try "Ask about this patient". The first request after the app has been idle takes about 5–10 s, because Cloud Run starts it from zero.

## Updating later

- **Code changes:** run step 6 again.
- **New notes:** generate them on your Mac, run step 6 (the notes are built into the image), then run `gcloud run jobs update index-notes --image <new image>` and `gcloud run jobs execute index-notes`.

## Staying free

- Artifact Registry gives 0.5 GB free, and each image is roughly 0.5 GB. Keep only the newest image: in the console go to **Artifact Registry → cloud-run-source-deploy → Cleanup policies**, then add a "keep most recent: 1" policy.
- Check **Billing → Reports** after a day. It should show $0.
- When you're finished, `gcloud projects delete clinical-notes-demo-123` removes everything.

## Running locally (unchanged)

`docker compose up --build`, or `node server.js`. With no `GEMINI_API_KEY` set, the app uses Ollama on your Mac. With no `APP_PASSWORD` set, there's no login.
