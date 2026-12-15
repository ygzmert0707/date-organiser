import ReactMarkdown, { type Components } from 'react-markdown';

export function isSafeExternalUrl(value: string | undefined): value is string {
  if (!value || !/^https?:\/\//i.test(value)) return false;

  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}

const components: Components = {
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h3>{children}</h3>,
  a: ({ href, children }) => isSafeExternalUrl(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  img: () => null,
};

function normalizeLegacyMarkdown(content: string): string {
  return content
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim();
      if (/^•\s+/.test(trimmed)) return line.replace(/^\s*•\s+/, '- ');

      // The previous renderer treated a standalone bold line as a compact heading.
      const heading = trimmed.match(/^\*\*([^*]+)\*\*$/);
      return heading ? `${line.slice(0, line.indexOf(trimmed))}### ${heading[1]}` : line;
    })
    .join('\n');
}

export function MessageContent({ content }: { content: string }) {
  return <div className="message-content"><ReactMarkdown components={components}>{normalizeLegacyMarkdown(content)}</ReactMarkdown></div>;
}
