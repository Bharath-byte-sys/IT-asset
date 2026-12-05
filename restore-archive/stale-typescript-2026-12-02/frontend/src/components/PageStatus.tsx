import { useEffect, useRef } from 'react';
import { ArrowLeft, FileQuestion, LoaderCircle, ShieldOff, WifiOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import '../styles/page-status.css';

const icons = {
  loading: LoaderCircle,
  connection: WifiOff,
  denied: ShieldOff,
  'not-found': FileQuestion,
};

type StatusAction = { label: string; to: string } | { label: string; run: () => void };

interface PageStatusProps {
  kind: keyof typeof icons;
  title: string;
  description?: string;
  action?: StatusAction;
  inline?: boolean;
}

export function PageStatus({ kind, title, description, action, inline = false }: PageStatusProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const Icon = icons[kind];

  useEffect(() => {
    if (kind !== 'loading') heading.current?.focus({ preventScroll: true });
  }, [kind, title]);

  const content = (
    <section className="ui-status-panel" aria-labelledby="ui-status-heading" data-kind={kind}>
      <span className="ui-status-icon"><Icon size={25} aria-hidden="true" /></span>
      <h1 ref={heading} id="ui-status-heading" tabIndex={-1}>{title}</h1>
      {description && <p role={kind === 'loading' ? 'status' : kind === 'not-found' ? undefined : 'alert'}>{description}</p>}
      {action && ('to' in action ? (
        <Link className="ui-status-action" to={action.to}><ArrowLeft size={17} aria-hidden="true" />{action.label}</Link>
      ) : <button className="ui-status-action" type="button" onClick={action.run}>{action.label}</button>)}
    </section>
  );

  return inline ? content : <main className="ui-status-screen">{content}</main>;
}
