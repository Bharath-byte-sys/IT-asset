import { describe, expect, it } from 'vitest';
import { availableMethods, distinctSubscriptionLabels, ruleMethod } from '../src/modules/cost-allocation/allocation-presentation.js';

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

describe('availableMethods', () => {
    it('offers every method to any subscription, without License Based when there are no seats', () => {
        const all = ['dedicated', 'seat_based', 'equal', 'license_based', 'percentage', 'manual'];
        expect(availableMethods({ departmentId: null, pricingModel: null })).toEqual(all);
        expect(availableMethods({ departmentId: 3, pricingModel: 'per_seat' })).toEqual(all);
        expect(availableMethods({ pricingModel: 'fixed', seatlessPurchase: true }))
            .toEqual(all.filter(method => method !== 'license_based'));
    });
});

describe('ruleMethod', () => {
    it('reads a single 100% share as dedicated', () => {
        expect(ruleMethod({ method: 'percentage', targets: [{ departmentId: 1, percentage: '100.0000' }] })).toBe('dedicated');
        expect(ruleMethod({ method: 'percentage', targets: [{ departmentId: 1, percentage: '60' },
            { departmentId: 2, percentage: '40' }] })).toBe('percentage');
        expect(ruleMethod({ method: 'equal', targets: [{ departmentId: 1 }] })).toBe('equal');
    });
});
