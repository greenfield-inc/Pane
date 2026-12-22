import type { ComponentProps } from 'react';
import { Tooltip } from '../ui/Tooltip';

/** Apply the same wrapping and motion inside the tooltip portal on desktop and touch. */
export function ComposerTooltip({ content, ...props }: ComponentProps<typeof Tooltip>) {
  return <Tooltip delay={100} {...props} content={<span className="chat-tip">{content}</span>} />;
}
