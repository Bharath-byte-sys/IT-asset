import { Bell, Building2, Clock3, LockKeyhole, Settings2 } from 'lucide-react';
import { NotificationPolicySettings } from '../../notifications/NotificationPolicySettings.jsx';
import './admin-tools.css';
const settings = [
    { title: 'General', icon: Settings2, items: ['Workspace name', 'Locale and date format'] },
    { title: 'Notifications', icon: Bell, items: ['Approval event delivery', 'Recipient eligibility'] },
    { title: 'Security', icon: LockKeyhole, items: ['Session policy', 'Account password policy'] },
    { title: 'Organization', icon: Building2, items: ['Default division', 'Default cost center'] },
];
export function AdminSettingsPage() {
    return (<div className="admin-tools">
      <NotificationPolicySettings/>
      <aside className="admin-tools__settings-notice" aria-labelledby="admin-settings-preview">
        <Clock3 size={20} aria-hidden="true"/>
        <div>
          <strong id="admin-settings-preview">Additional settings</strong>
          <p>General, security, and organization controls remain read-only until their policies are approved.</p>
        </div>
      </aside>

      <div className="admin-tools__settings-grid">
        {settings.map(({ title, icon: Icon, items }) => (<section key={title} className="admin-tools__panel admin-tools__settings-card" aria-label={title}>
            <div className="admin-tools__settings-heading">
              <span className="admin-tools__icon"><Icon size={20} aria-hidden="true"/></span>
              <h2>{title}</h2>
            </div>
            <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>))}
      </div>
    </div>);
}
