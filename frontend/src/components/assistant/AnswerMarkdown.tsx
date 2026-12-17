import { openUrl } from "@tauri-apps/plugin-opener";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const isWebLink = (href: string | undefined): href is string => {
  try {
    return href !== undefined && ["http:", "https:"].includes(new URL(href).protocol);
  } catch {
    return false;
  }
};

const components: Components = {
  // Only web links open, in the browser; anything else stays as plain text.
  a: ({ href, children }) =>
    isWebLink(href) ? (
      <button
        type="button"
        onClick={() => void openUrl(href)}
        className="text-teal-700 underline hover:text-teal-900 dark:text-teal-300 dark:hover:text-teal-100"
      >
        {children}
      </button>
    ) : (
      <span>{children}</span>
    ),
  // Never fetch an image: its address could carry figures out of the app. Its description stays.
  img: ({ alt }) => (alt ? <span>[{alt}]</span> : null),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="min-w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th
      style={style}
      className="border-b border-slate-300 px-2 py-1 text-left font-semibold dark:border-slate-600"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-b border-slate-200 px-2 py-1 dark:border-slate-700">
      {children}
    </td>
  ),
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
  h1: ({ children }) => <h3 className="mt-3 mb-1 text-base font-semibold">{children}</h3>,
  h2: ({ children }) => <h3 className="mt-3 mb-1 text-base font-semibold">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-3 mb-1 font-semibold">{children}</h4>,
  code: ({ children }) => (
    <code className="rounded bg-slate-100 px-1 py-0.5 text-[0.9em] dark:bg-slate-800">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded bg-slate-100 p-2 text-xs dark:bg-slate-800">
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-4 border-slate-300 pl-3 text-slate-600 dark:border-slate-600 dark:text-slate-300">
      {children}
    </blockquote>
  ),
};

/** A model's answer, formatted from its markdown. Raw HTML in it is dropped, never run. */
export function AnswerMarkdown({ text }: { text: string }) {
  return (
    <div className="break-words leading-relaxed">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {text}
      </Markdown>
    </div>
  );
}
