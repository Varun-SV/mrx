# Provider Setup

Choose a provider independently for each role in `mrx setup` or `/config` in chat. Enter an exact model ID available on your server or account. The snippets below show example roles within a complete file.

For cloud providers, select **API key** and enter the key in the masked prompt. MRX can save it in Windows Credential Manager, macOS Keychain or Linux Secret Service. You can also select environment lookup. See [API key storage and rotation](CONFIGURATION.md) before moving a configuration to another computer.

Run `mrx check --offline` to validate the file. Run `mrx check` to contact each role's provider. Requests may incur charges.

---

## Ollama (default)

**Best for:** Local, private, zero-cost inference. No API key required.

**Setup:**
```bash
# Install Ollama
curl -fsSL https://ollama.ai/install.sh | sh

# Pull models
ollama pull qwen3:8b        # good reasoner
ollama pull llama3.1:8b     # good executor
```

**Config:**
```yaml
models:
  reasoner:
    provider: ollama
    model: qwen3:8b
    baseUrl: http://localhost:11434/api  # optional, this is the default
```

**Known limitations:** Requires Ollama to be running locally. Tool calling support varies by model.

---

## OpenAI

**Setup:** Get an API key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys)

The environment variable is `OPENAI_API_KEY`.

**Config:**
```yaml
models:
  executor:
    provider: openai
    model: gpt-4o-mini
```

**Supported models:** `gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo`, `o1-mini`, `o1-preview`, and all other OpenAI chat models.

---

## Anthropic

**Setup:** Get an API key at [console.anthropic.com](https://console.anthropic.com)

The environment variable is `ANTHROPIC_API_KEY`.

**Config:**
```yaml
models:
  reasoner:
    provider: anthropic
    model: claude-3-5-sonnet-20241022
```

**Supported models:** `claude-3-5-sonnet-20241022`, `claude-3-haiku-20240307`, `claude-3-opus-20240229`, and all Claude 3+ models.

---

## Google Gemini

**Setup:** Get an API key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey)

The environment variable is `GOOGLE_API_KEY`.

**Config:**
```yaml
models:
  tool_caller:
    provider: google
    model: gemini-1.5-flash
```

**Supported models:** `gemini-1.5-pro`, `gemini-1.5-flash`, `gemini-2.0-flash`, and others.

---

## LM Studio

**Best for:** Local inference with a GUI model manager.

**Setup:**
1. Download and install [LM Studio](https://lmstudio.ai/)
2. Download a model inside the app
3. Start the local server: **Local Server** tab → **Start Server**
4. Server runs on `http://localhost:1234` by default

**Config:**
```yaml
models:
  executor:
    provider: lmstudio
    model: lmstudio-community/meta-llama-3.1-8b-instruct-gguf
    baseUrl: http://localhost:1234/v1  # optional, this is the default
```

**Known limitations:** Server must be manually started in the LM Studio app before use.

---

## OpenRouter

**Best for:** Access to 100+ models from many providers via a single API key.

**Setup:** Get an API key at [openrouter.ai/keys](https://openrouter.ai/keys)

The environment variable is `OPENROUTER_API_KEY`.

**Config:**
```yaml
models:
  tool_caller:
    provider: openrouter
    model: google/gemini-flash-1.5
    # model: meta-llama/llama-3.1-8b-instruct
    # model: mistralai/mistral-7b-instruct
```

**Supported models:** Browse all available models at [openrouter.ai/models](https://openrouter.ai/models).

**Known limitations:** Pricing and rate limits vary per model. Check the OpenRouter dashboard.
