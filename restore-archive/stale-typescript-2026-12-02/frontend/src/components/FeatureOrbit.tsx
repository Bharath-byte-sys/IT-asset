import { useState } from 'react';
import { Building2, ChartNoAxesCombined, CreditCard, KeyRound, Package, RefreshCw } from 'lucide-react';
import { FeatureBadge } from './FeatureBadge';
import otterMascot from '../assets/otter-mascot.png';
import otterMascotWebp from '../assets/otter-mascot.webp';

const features = [
  { label: 'Subscriptions', icon: RefreshCw, position: 'top' },
  { label: 'Vendors & Products', icon: Package, position: 'upper-left' },
  { label: 'Licenses', icon: KeyRound, position: 'upper-right' },
  { label: 'Organization', icon: Building2, position: 'lower-left' },
  { label: 'Finance & Renewals', icon: CreditCard, position: 'lower-right' },
  { label: 'Reports', icon: ChartNoAxesCombined, position: 'bottom' },
];

export function FeatureOrbit() {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <div className="feature-orbit">
      <div className="orbit-line" aria-hidden="true" />
      <div className="mascot-stage" aria-hidden="true">
        {!imageFailed && (
          <picture className="mascot-picture">
            <source srcSet={otterMascotWebp} type="image/webp" />
            <img className="mascot-image" src={otterMascot} alt="" width={640} height={640}
              loading="lazy" decoding="async" onError={() => setImageFailed(true)} />
          </picture>
        )}
      </div>
      <ul className="feature-list" aria-label="Asset management features">
        {features.map((feature) => <FeatureBadge key={feature.position} {...feature} />)}
      </ul>
    </div>
  );
}
