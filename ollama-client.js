// ollama-client.js — one shared connection to Ollama.
// On your Mac it's at localhost. Inside Docker, compose.yaml sets OLLAMA_HOST
// so the container can reach the Ollama app running on your Mac.
import { Ollama } from 'ollama';

export default new Ollama({ host: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434' });
