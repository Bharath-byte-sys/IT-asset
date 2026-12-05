import { ShieldCheck } from 'lucide-react';
import { FeatureOrbit } from './FeatureOrbit';

export function LoginBrandSection() {
  return (
    <section className="brand-section" aria-labelledby="brand-title">
      <div className="brand-copy">
        <span className="brand-mark" aria-hidden="true"><ShieldCheck size={25} strokeWidth={1.7} /></span>
        <h2 id="brand-title">IT Asset<br /><span>Management System</span></h2>
        <p>Subscription &amp; License Management</p>
      </div>
      <FeatureOrbit />
      <p className="brand-footer"><ShieldCheck size={15} aria-hidden="true" /> Secure access <span aria-hidden="true">•</span> Role-based permissions</p>
    </section>
  );
}
