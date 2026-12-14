# Connect your own model

Glazecode never ships with a model and never routes through anyone's cloud. You choose the endpoint.

**Quick start with Ollama (free, runs on your PC):**

```
ollama pull qwen2.5-coder:7b
ollama pull qwen2.5-coder:1.5b
```

Then run **Glazecode: Connect AI Model…**, pick *Ollama*, use `qwen2.5-coder:7b` for chat and `qwen2.5-coder:1.5b` for autocomplete.

Works the same with LM Studio, llama.cpp, vLLM, LocalAI, a server in your house, or any OpenAI/Anthropic-compatible API.
