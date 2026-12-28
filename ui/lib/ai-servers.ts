// Any OpenAI-compatible server works (Custom); these are just the addresses nobody should have to look up.
export const isLocal = (u: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(u);
export const SERVERS = [
  { logo: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1' },
  { logo: 'anthropic', name: 'Anthropic', url: 'https://api.anthropic.com/v1' },
  { logo: 'google', name: 'Google AI', url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { logo: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  { logo: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
  { logo: 'github', name: 'GitHub Models', url: 'https://models.github.ai/inference' },
  { logo: 'ollama', name: 'Ollama', url: 'http://localhost:11434/v1' },
];
