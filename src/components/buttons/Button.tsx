import clsx from 'clsx';
import { MouseEventHandler, ReactNode } from 'react';

// A control on the dark frame around the map. Icon-first; the label hides on narrow screens
// but stays available to screen readers and as a tooltip.
export default function Button(props: {
  className?: string;
  href?: string;
  icon?: ReactNode;
  onClick?: MouseEventHandler;
  title?: string;
  pressed?: boolean;
  children: ReactNode;
}) {
  const content = (
    <>
      {props.icon}
      <span className="hidden xl:inline">{props.children}</span>
    </>
  );
  const className = clsx('btn-ghost', props.pressed && 'text-ember-soft', props.className);
  const label = typeof props.children === 'string' ? props.children : undefined;
  if (props.href) {
    return (
      <a className={className} href={props.href} title={props.title ?? label} aria-label={label}>
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      onClick={props.onClick}
      title={props.title ?? label}
      aria-label={label}
      aria-pressed={props.pressed}
    >
      {content}
    </button>
  );
}
