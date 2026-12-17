import { openUrl } from "@tauri-apps/plugin-opener";
import { buttonClass, primaryClass } from "../components/common/styles";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { api, browserTabUrl, errorMessage, insideTauri } from "../api/client";
import { applyTheme } from "../lib/theme";
import type { Health, PlaidEnvironment, PlaidStatus, Settings } from "../types/api";
import { Select } from "../components/common/Select";
import { StatusOverview } from "../components/data/StatusOverview";
import { UpdateCheck } from "../components/data/UpdateCheck";
import { RemindersSettings } from "../components/settings/RemindersSettings";
import { LocalAiSettings } from "../components/settings/LocalAiSettings";
import { fetchShared } from "../hooks/useApi";

const ENVIRONMENT_HELP: Record<PlaidEnvironment, string> = {
  fake: "Made-up banks, to see how the app works. Nothing leaves your computer and no Plaid account is needed.",
  sandbox:
    "Plaid's test banks with fake data, for trying the Plaid connection. Needs your Plaid Sandbox keys.",
  production:
    "Your real banks. Needs your Plaid client ID and Production secret (see the steps above).",
};

const inputClass =
  "block rounded border border-slate-300 bg-white px-2 py-1 dark:border-slate-600 dark:bg-slate-800";

/**
 * One layout for every setting: the label on its own line, then the control, then helper text
 * below it, with even gaps. The label is a real <label> for the control with the given id.
 */
function SettingRow({
  id,
  label,
  help,
  children,
}: {
  id: string;
  label: string;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children}
      {help && (
        <div id={`${id}-help`} className="space-y-2 text-xs text-slate-500">
          {help}
        </div>
      )}
    </div>
  );
}

/**
 * A whole-number setting. It saves when you press Enter or click away (not on every keystroke,
 * which would save "4" on the way to typing "45"), and explains an out-of-range entry in place.
 */
function NumberSetting({
  label,
  help,
  value,
  min,
  max,
  disabled,
  onSave,
}: {
  label: string;
  help: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onSave: (value: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState(String(value));
  const [problem, setProblem] = useState<string | null>(null);

  // Follow the saved value if it changes from elsewhere.
  useEffect(() => setDraft(String(value)), [value]);

  async function commit(): Promise<void> {
    const parsed = Number(draft);
    if (draft.trim() === "" || !Number.isInteger(parsed) || parsed < min || parsed > max) {
      setProblem(`Enter a whole number from ${min} to ${max}.`);
      return;
    }
    setProblem(null);
    if (parsed !== value) await onSave(parsed);
  }

  const id = useId();
  return (
    <SettingRow
      id={id}
      label={label}
      help={
        <>
          {problem && (
            <p role="alert" className="text-red-600">
              {problem}
            </p>
          )}
          <p>{help}</p>
        </>
      }
    >
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={draft}
        disabled={disabled}
        aria-invalid={problem !== null}
        aria-describedby={`${id}-help`}
        onChange={(e) => {
          setDraft(e.target.value);
          setProblem(null);
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className={`${inputClass} w-32`}
      />
    </SettingRow>
  );
}

function CredentialsForm({
  environment,
  saved,
  onChanged,
  onError,
}: {
  environment: "sandbox" | "production";
  saved: boolean;
  onChanged: (status: PlaidStatus["credentialsSaved"]) => void;
  onError: (message: string) => void;
}) {
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const formId = useId();

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await api<{ credentialsSaved: PlaidStatus["credentialsSaved"] }>(
        "/plaid/credentials",
        { method: "PUT", body: JSON.stringify({ environment, clientId, secret }) },
      );
      // The secret is write-only: clear the fields so it is not left sitting in the page.
      setClientId("");
      setSecret("");
      onChanged(result.credentialsSaved);
    } catch (error) {
      onError(errorMessage(error, "Could not save the credentials."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    setBusy(true);
    try {
      const result = await api<{ credentialsSaved: PlaidStatus["credentialsSaved"] }>(
        `/plaid/credentials/${environment}`,
        { method: "DELETE" },
      );
      onChanged(result.credentialsSaved);
    } catch (error) {
      onError(errorMessage(error, "Could not remove the credentials."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void save(e)}
      className="space-y-2 rounded-md border border-slate-200 p-3 dark:border-slate-700"
    >
      <p className="text-sm">
        {saved ? (
          <span className="font-medium text-gain-700 dark:text-gain-400">
            Plaid {environment} credentials are saved.
          </span>
        ) : (
          <span className="font-medium text-amber-700 dark:text-amber-400">
            No Plaid {environment} credentials saved yet.
          </span>
        )}{" "}
        <span className="text-slate-500">
          They are stored encrypted on this computer and are never shown again.
        </span>
      </p>
      <SettingRow id={`${formId}-client`} label="Client ID">
        <input
          id={`${formId}-client`}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className={`${inputClass} w-full`}
        />
      </SettingRow>
      <SettingRow
        id={`${formId}-secret`}
        label={`${environment === "sandbox" ? "Sandbox" : "Production"} secret`}
      >
        <input
          id={`${formId}-secret`}
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className={`${inputClass} w-full`}
        />
      </SettingRow>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy || clientId.trim() === "" || secret.trim() === ""}
          className={primaryClass}
        >
          {saved ? "Replace credentials" : "Save credentials"}
        </button>
        {saved && (
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy}
            className={buttonClass}
          >
            Remove
          </button>
        )}
      </div>
    </form>
  );
}

/** How to get Plaid keys, step by step, for someone who has never heard of Plaid. */
function PlaidGuide() {
  return (
    <div className="space-y-2 rounded-lg border border-brand-200 bg-brand-50/60 p-4 text-sm dark:border-brand-900 dark:bg-brand-950/30">
      <p className="font-medium">To connect your real banks</p>
      <p className="text-slate-600 dark:text-slate-300">
        This app connects to banks through Plaid, the service behind many finance apps. Plaid needs
        a free account of your own; the app then talks to Plaid directly from this computer.
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-slate-700 dark:text-slate-200">
        <li>
          Create a free account at{" "}
          <a
            href="https://dashboard.plaid.com/signup"
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              // The desktop window opens outside links in the default browser.
              if (insideTauri) {
                e.preventDefault();
                void openUrl("https://dashboard.plaid.com/signup");
              }
            }}
            className="text-brand-700 underline dark:text-brand-300"
          >
            dashboard.plaid.com
          </a>
          .
        </li>
        <li>
          In Plaid&apos;s dashboard, ask for access to real banks (&quot;Production&quot;) for
          personal use. Approval can take a few days.
        </li>
        <li>
          Under Developers → Keys, copy your <em>client ID</em> and <em>Production secret</em>.
        </li>
        <li>
          Below, choose &quot;My real banks&quot;, paste the two keys, and save. They are stored
          encrypted on this computer.
        </li>
        <li>Go to Accounts and choose Connect an account.</li>
      </ol>
      <p className="text-xs text-slate-500">
        No Plaid account? You can still import a CSV your bank&apos;s website exports, or keep
        accounts by hand, on the Accounts page.
      </p>
    </div>
  );
}

export function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [plaid, setPlaid] = useState<PlaidStatus | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        setSettings(await api<Settings>("/settings"));
        setPlaid(await api<PlaidStatus>("/plaid/status"));
        setHealth(await api<Health>("/health"));
      } catch {
        setError("Could not load settings from the background service.");
      }
    })();
  }, []);

  async function save(patch: Partial<Settings>): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      const saved = await api<Settings>("/settings", {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setSettings(saved);
      void fetchShared<Settings>("/settings", true);
      // The new look shows straight away, without waiting for the next launch.
      if (patch.theme) applyTheme(saved.theme);
      if (patch.plaidEnvironment) setPlaid(await api<PlaidStatus>("/plaid/status"));
    } catch (e) {
      setError(errorMessage(e, "Could not save that change."));
    } finally {
      setSaving(false);
    }
  }

  const tabUrl = browserTabUrl();

  // Opened with ?show=bank (from the welcome or the sample-data banner): go to bank setup.
  const [params] = useSearchParams();
  useEffect(() => {
    if (params.get("show") === "bank" && settings && plaid) {
      document.getElementById("bank")?.scrollIntoView({ block: "start" });
    }
  }, [params, settings, plaid]);

  return (
    <section className="max-w-xl space-y-8 xl:max-w-4xl">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <StatusOverview />
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      {settings && plaid && (
        <div id="bank" className="space-y-4">
          <h2 className="text-lg font-medium">Connecting your banks</h2>
          {(settings.plaidEnvironment === "fake" ||
            (settings.plaidEnvironment === "production" && !plaid.credentialsSaved.production)) && (
            <PlaidGuide />
          )}

          <SettingRow
            id="plaid-environment"
            label="Where your bank data comes from"
            help={
              <>
                <p>{ENVIRONMENT_HELP[settings.plaidEnvironment]}</p>
                <p>
                  Each choice keeps its own connections. Switching hides the others but does not
                  delete them.
                </p>
              </>
            }
          >
            <Select
              id="plaid-environment"
              aria-describedby="plaid-environment-help"
              value={settings.plaidEnvironment}
              disabled={saving}
              onChange={(e) => void save({ plaidEnvironment: e.target.value as PlaidEnvironment })}
              className={inputClass}
            >
              <option value="fake">Sample data (made-up banks, to try the app)</option>
              <option value="production">My real banks (through Plaid)</option>
              <option value="sandbox">Plaid's test banks (for developers)</option>
            </Select>
          </SettingRow>

          {settings.plaidEnvironment !== "fake" && (
            <CredentialsForm
              key={settings.plaidEnvironment}
              environment={settings.plaidEnvironment}
              saved={plaid.credentialsSaved[settings.plaidEnvironment]}
              onChanged={(credentialsSaved) => setPlaid({ ...plaid, credentialsSaved })}
              onError={setError}
            />
          )}
        </div>
      )}

      {settings && (
        <div className="space-y-4">
          <h2 className="text-lg font-medium">Appearance</h2>
          <SettingRow id="theme" label="Theme">
            <Select
              id="theme"
              value={settings.theme}
              disabled={saving}
              onChange={(e) => void save({ theme: e.target.value as Settings["theme"] })}
              className={inputClass}
            >
              <option value="system">Match system</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          </SettingRow>
        </div>
      )}

      {settings && (
        <RemindersSettings
          reminders={settings.reminders}
          disabled={saving}
          onSave={(reminders) => save({ reminders })}
        />
      )}

      {settings && <LocalAiSettings settings={settings} disabled={saving} onSave={save} />}

      {settings && (
        <details className="space-y-4 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
          <summary className="cursor-pointer text-lg font-medium">
            Advanced: when to sync, and how much history
          </summary>
          <p className="text-sm text-slate-500">The usual settings suit most people.</p>
          <NumberSetting
            label="Minutes between syncs at launch"
            help="When you open the app, it syncs a connection only if its last successful sync was longer ago than this. Reopening the app sooner skips the sync. Use 0 to sync every time. The Sync now button always syncs immediately."
            value={settings.syncCooldownMinutes}
            min={0}
            max={1440}
            disabled={saving}
            onSave={(minutes) => save({ syncCooldownMinutes: minutes })}
          />
          <NumberSetting
            label="Also sync while the app stays open, every (minutes)"
            help="0 means off: sync only at launch and with the Sync now button. A failed attempt is retried no more often than every 5 minutes. Changes apply right away."
            value={settings.autoSyncIntervalMinutes}
            min={0}
            max={1440}
            disabled={saving}
            onSave={(minutes) => save({ autoSyncIntervalMinutes: minutes })}
          />
          <NumberSetting
            label="Days of history to request for new connections"
            help="Between 30 and 730. Plaid fixes this when a connection is created, so it cannot be increased later for existing connections."
            value={settings.plaidDaysRequested}
            min={30}
            max={730}
            disabled={saving}
            onSave={(days) => save({ plaidDaysRequested: days })}
          />
        </details>
      )}

      {insideTauri && tabUrl && (
        <div>
          <h2 className="text-lg font-medium">Use in a browser tab</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Opens this app in your default browser. It only works while this window stays open.
          </p>
          <button
            type="button"
            onClick={() => {
              openUrl(tabUrl).catch(() => setError("Could not open your default browser."));
            }}
            className="mt-2 rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
          >
            Open in browser
          </button>
        </div>
      )}

      <UpdateCheck version={health?.version ?? null} />

      {health && (
        <p className="text-xs text-slate-500">
          Version {health.version} · database {health.database ? "OK" : "unavailable"}
        </p>
      )}
    </section>
  );
}
