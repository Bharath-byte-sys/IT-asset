import { NotificationPolicySettings } from '../../notifications/NotificationPolicySettings.jsx';
import { ApprovalPolicy } from '../../approvals/ApprovalPolicy.jsx';
import { useApiSessionError } from '../../auth/useApiSessionError.js';
import '../records/records.css';
import '../../approvals/approvals.css';
import './admin-tools.css';
const noop = () => {};

export function AdminSettingsPage() {
    const handleSessionError = useApiSessionError();
    return (<div className="admin-tools">
      {/* Purchase approval: IT Admins with the settings grant choose the mode, threshold and decision-makers here. */}
      <div id="purchase-approval">
        <ApprovalPolicy onChange={noop} handleSessionError={handleSessionError}/>
      </div>
      <NotificationPolicySettings/>
    </div>);
}
