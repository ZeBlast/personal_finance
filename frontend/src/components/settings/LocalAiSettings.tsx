import { useEffect, useId, useState, type FormEvent } from "react";
import { api, errorMessage } from "../../api/client";
import type { LocalModelDiscovery, Settings } from "../../types/api";
import { Select } from "../common/Select";
import { buttonClass, primaryClass } from "../common/styles";

const inputClass =
  "block w-full max-w-md rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800";

export function LocalAiSettings({
  settings,
  disabled,
  onSave,
}: {
  settings: Settings;
  disabled: boolean;
  onSave: (patch: Partial<Settings>) => Promise<void>;
}) {
  const enabledId = useId();
  const urlId = useId();
  const modelId = useId();
  const summaryId = useId();

  const [urlDraft, setUrlDraft] = useState(settings.localLlmUrl);
  const [modelDraft, setModelDraft] = useState(settings.localLlmModel);
  const [checking, setChecking] = useState(false);
  const [discovery, setDiscovery] = useState<LocalModelDiscovery | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => setUrlDraft(settings.localLlmUrl), [settings.localLlmUrl]);
  useEffect(() => setModelDraft(settings.localLlmModel), [settings.localLlmModel]);

  async function checkServer(targetUrl = urlDraft): Promise<void> {
    setChecking(true);
    setLocalError(null);
    try {
      const result = await api<LocalModelDiscovery>(
        `/local-llm/models?url=${encodeURIComponent(targetUrl.trim())}`,
      );
      setDiscovery(result);
      if (result.reachable && result.models.length > 0 && !modelDraft.trim()) {
        const first = result.models[0]!;
        setModelDraft(first);
        await onSave({ localLlmUrl: targetUrl.trim(), localLlmModel: first });
      }
    } catch (e) {
      setDiscovery(null);
      setLocalError(errorMessage(e, "Could not check the local model server."));
    } finally {
      setChecking(false);
    }
  }

  async function saveConnection(e: FormEvent): Promise<void> {
    e.preventDefault();
    setLocalError(null);
    await onSave({
      localLlmUrl: urlDraft.trim(),
      localLlmModel: modelDraft.trim(),
    });
  }

  return (
    <div id="local-ai" className="space-y-4">
      <h2 className="text-lg font-medium">Local AI Assistant</h2>
      <p className="text-sm text-slate-500">
        Chat with your financial data using a model running on this computer (Ollama, LM Studio, or
        another OpenAI-compatible server on <code>127.0.0.1</code>). Requests never leave your
        machine.
      </p>

      <label htmlFor={enabledId} className="flex items-center gap-2 text-sm font-medium">
        <input
          id={enabledId}
          type="checkbox"
          checked={settings.localLlmEnabled}
          disabled={disabled}
          onChange={(e) => void onSave({ localLlmEnabled: e.target.checked })}
        />
        Enable Local AI Assistant (the Assistant page in the sidebar, or Ctrl+J)
      </label>

      {settings.localLlmEnabled && (
        <form
          onSubmit={(e) => void saveConnection(e)}
          className="space-y-4 rounded-lg border border-slate-200 p-4 dark:border-slate-700"
        >
          <div className="space-y-1.5 text-sm">
            <label htmlFor={urlId} className="block font-medium">
              Local model server URL
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id={urlId}
                type="url"
                value={urlDraft}
                disabled={disabled || checking}
                onChange={(e) => setUrlDraft(e.target.value)}
                placeholder="http://127.0.0.1:11434"
                className={inputClass}
              />
              <button
                type="button"
                disabled={disabled || checking}
                onClick={() => void checkServer()}
                className={buttonClass}
              >
                {checking ? "Checking..." : "Check connection"}
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Must be a local address (<code>http://127.0.0.1</code> or{" "}
              <code>http://localhost</code>). Default Ollama port is <code>11434</code>; LM Studio
              is <code>1234</code>.
            </p>
            <p className="text-xs text-slate-500">
              Give the model a context of at least 8,000 tokens (16,000 is better), or it can lose
              its instructions in longer chats. LM Studio needs nothing: the app loads the model
              there with a 16,384-token context (or the model&apos;s maximum, if lower) and keeps it
              loaded for an hour after the last question. In Ollama, set{" "}
              <code>OLLAMA_CONTEXT_LENGTH</code> to <code>16384</code> and restart it.
            </p>
          </div>

          <div className="space-y-1.5 text-sm">
            <label htmlFor={modelId} className="block font-medium">
              Model name
            </label>
            {discovery?.reachable && discovery.models.length > 0 ? (
              <Select
                id={modelId}
                value={modelDraft}
                disabled={disabled}
                onChange={(e) => setModelDraft(e.target.value)}
                className={inputClass}
              >
                <option value="">Select a local model...</option>
                {discovery.models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            ) : (
              <input
                id={modelId}
                type="text"
                value={modelDraft}
                disabled={disabled}
                onChange={(e) => setModelDraft(e.target.value)}
                placeholder="e.g. llama3.2, qwen2.5:7b"
                className={inputClass}
              />
            )}
            {discovery && (
              <p
                className={`text-xs ${
                  discovery.reachable ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600"
                }`}
              >
                {discovery.reachable
                  ? `Connected (${discovery.serverKind}): ${discovery.models.length} model(s) found.`
                  : (discovery.error ?? "Server not reachable.")}
              </p>
            )}
          </div>

          <label htmlFor={summaryId} className="flex items-center gap-2 text-sm">
            <input
              id={summaryId}
              type="checkbox"
              checked={settings.localLlmIncludeSummary}
              disabled={disabled}
              onChange={(e) => void onSave({ localLlmIncludeSummary: e.target.checked })}
            />
            Include net worth &amp; account balances in the assistant&apos;s starting context
          </label>

          {localError && (
            <p role="alert" className="text-sm text-red-600">
              {localError}
            </p>
          )}

          <button type="submit" disabled={disabled} className={primaryClass}>
            Save Local AI settings
          </button>
        </form>
      )}
    </div>
  );
}
