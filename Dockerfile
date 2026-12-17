# Dockerfile — the recipe for building the app's container image.

# Start from an official image that already has Node.js installed
FROM node:24-slim

# Work inside /app in the container
WORKDIR /app

# Install dependencies first (Docker caches this step, so rebuilds are fast
# when only your code changes, not package.json)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copy the rest of the project in (minus anything listed in .dockerignore)
COPY . .

# Download the embedding model now, while building, so the app works offline later
RUN node -e "import('@huggingface/transformers').then(({ pipeline }) => pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2'))"

# Inside a container the app must listen on all interfaces so traffic can reach it
ENV HOST=0.0.0.0

# The web app listens on port 3000 (Cloud Run overrides this with its PORT variable)
EXPOSE 3000

# When the container starts: just the web app.
# Loading notes into the database is a separate step (compose.yaml runs it first locally;
# on Cloud Run it's a one-off "job"), so the app starts fast.
CMD ["node", "server.js"]
