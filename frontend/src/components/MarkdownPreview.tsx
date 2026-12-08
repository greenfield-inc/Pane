import React, { memo, useMemo } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MermaidRenderer } from './MermaidRenderer';

interface CodeComponentProps extends React.HTMLAttributes<HTMLElement> {
  node?: unknown;
  className?: string;
  children?: React.ReactNode;
}

/** What a custom image renderer receives. */
export interface MarkdownImageProps {
  src?: string;
  alt?: string;
}

interface MarkdownPreviewProps {
  content: string;
  className?: string;
  id?: string;
  /**
   * Renders each image itself, given its source as written (a local path or a data URL too, which
   * the default renderer drops). Links keep the default safe URL filter.
   */
  image?: (props: MarkdownImageProps) => React.ReactNode;
}

const REMARK_PLUGINS = [remarkGfm];

const keepImageSources = (url: string, key: string): string => (key === 'src' ? url : defaultUrlTransform(url));

// The element renderers live here, outside the component, so they are the same functions on every
// render. React takes a new function for a new component type and rebuilds every element under it:
// defined inline, each render of the preview threw away and recreated the whole document's DOM.
const COMPONENTS: Components = {
  code({ node: _node, className, children, ...props }: CodeComponentProps) {
    const match = /language-(\w+)/.exec(className || '');
    const language = match ? match[1] : '';
    const codeString = String(children).replace(/\n$/, '');
    
    // Check if this is an inline code element
    const inline = !className || !className.includes('language-');

    if (!inline && language === 'mermaid') {
      // Keyed by the chart, so a changed chart gets a new renderer: one showing an error has no
      // element left to draw into.
      return <MermaidRenderer key={codeString} chart={codeString} id="preview" />;
    }

    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
  // Style other markdown elements
  h1: ({ children }) => <h1 className="text-3xl font-bold mt-6 mb-4 text-text-primary">{children}</h1>,
  h2: ({ children }) => <h2 className="text-2xl font-bold mt-5 mb-3 text-text-primary">{children}</h2>,
  h3: ({ children }) => <h3 className="text-xl font-bold mt-4 mb-2 text-text-primary">{children}</h3>,
  h4: ({ children }) => <h4 className="text-lg font-bold mt-3 mb-2 text-text-primary">{children}</h4>,
  p: ({ children }) => <p className="mb-4 text-text-primary">{children}</p>,
  ul: ({ children }) => <ul className="list-disc mb-4 ml-6 text-text-primary">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal mb-4 ml-6 text-text-primary">{children}</ol>,
  li: ({ children }) => <li className="mb-2 text-text-primary">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-4 border-border-secondary pl-4 italic my-4 text-text-tertiary">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto mb-4">
      <table className="min-w-full border-collapse border border-border-primary">
        {children}
      </table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border-primary px-4 py-2 bg-surface-secondary font-semibold text-left text-text-primary">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-border-primary px-4 py-2 text-text-primary">
      {children}
    </td>
  ),
  a: ({ href, children }) => (
    <a href={href} className="text-interactive-on-dark" target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  hr: () => <hr className="my-6 border-border-primary" />,
};

const MarkdownPreviewView: React.FC<MarkdownPreviewProps> = ({ content, className = '', image }) => {
  const components = useMemo<Components>(() => (image ? {
    ...COMPONENTS,
    img: ({ node: _node, src, alt }) => image({ src: src === undefined ? undefined : String(src), alt }),
  } : COMPONENTS), [image]);

  return (
    <div className={`markdown-preview ${className}`}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        urlTransform={image ? keepImageSources : defaultUrlTransform}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};

/** Parses and renders again only when its content, class or image renderer changes. */
export const MarkdownPreview = memo(MarkdownPreviewView);
