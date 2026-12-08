import { describe, expect, it } from 'vitest';
import { distinctSubscriptionLabels, setupGap } from '../src/modules/cost-allocation/allocation-presentation.js';

describe('distinctSubscriptionLabels', () => {
    it('adds the vendor only where names repeat, then the reference or record number', () => {
        const labels = distinctSubscriptionLabels([
            { id: 1, subscriptionName: 'Fixture Site', vendorName: 'Vendor A' },
            { id: 2, subscriptionName: 'Fixture Site', vendorName: 'Vendor B' },
            { id: 3, subscriptionName: 'Fixture Plan', vendorName: 'Vendor C', subscriptionReferenceId: 'REF-3' },
            { id: 4, subscriptionName: 'Fixture Plan', vendorName: 'Vendor C' },
            { id: 5, subscriptionName: 'Fixture Unique', vendorName: 'Vendor D' },
        ]);
        expect([...labels.values()]).toEqual([
            'Fixture Site · Vendor A', 'Fixture Site · Vendor B',
            'Fixture Plan · Vendor C · REF-3', 'Fixture Plan · Vendor C · #4', 'Fixture Unique',
        ]);
    });
});

describe('setupGap', () => {
    it('explains only subscriptions that no allocation method fits', () => {
        expect(setupGap({ departmentId: null, pricingModel: null })).toBe('set pricing model or owning department');
        expect(setupGap({ departmentId: 3, pricingModel: null })).toBeNull();
        expect(setupGap({ departmentId: null, pricingModel: 'per_seat' })).toBeNull();
    });
});
