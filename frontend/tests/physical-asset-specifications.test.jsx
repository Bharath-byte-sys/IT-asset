import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { PhysicalAssetProvider } from '../src/modules/physical-assets/PhysicalAssetStore.jsx';
import { PhysicalAssetWorkspace } from '../src/modules/physical-assets/PhysicalAssetWorkspace.jsx';
import { createFakePhysicalAssetApi, fixtureMasters } from './physical-asset-api.fixture.js';

function open(api, page) {
    return render(<MemoryRouter><PhysicalAssetProvider api={api} enabled>
        <PhysicalAssetWorkspace page={page} role="admin"/>
    </PhysicalAssetProvider></MemoryRouter>);
}

function dialog(name) {
    return within(screen.getByRole('dialog', { name, exact: true }));
}

async function selectModel(user, form, categoryId, modelId) {
    await user.selectOptions(form.getByLabelText('Category', { exact: true }), String(categoryId));
    await user.selectOptions(form.getByLabelText('Manufacturer', { exact: true }), '2');
    await user.selectOptions(form.getByLabelText('Model', { exact: true }), String(modelId));
}

it('stages examples for Laptop, Monitor and Network and saves attributes only when requested', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const monitor = await api.createMaster('categories', { code: 'MON', name: 'Monitor', status: 'active' });
    const network = await api.createMaster('categories', { code: 'NET', name: 'Network', status: 'active' });
    const user = userEvent.setup();
    open(api, 'masters');
    await user.click(await screen.findByRole('button', { name: 'Specification Attributes', exact: true }));
    await user.click(await screen.findByRole('button', { name: 'Add Specification Attribute', exact: true }));
    const form = dialog('Add Specification Attribute');
    for (const [id, example] of [[monitor.id, 'Resolution'], [network.id, 'Port Count'], [1, 'RAM']]) {
        await user.selectOptions(form.getByLabelText('Category', { exact: true }), String(id));
        const examples = within(form.getByLabelText('Specification example', { exact: true }));
        expect(examples.getByRole('option', { name: example, exact: true })).toBeVisible();
        if (id !== 1) expect(examples.queryByRole('option', { name: 'Processor', exact: true })).toBeNull();
    }
    await user.selectOptions(form.getByLabelText('Specification example', { exact: true }), 'ram');
    expect(form.getByLabelText('Label', { exact: true })).toHaveValue('RAM');
    expect(form.getByLabelText('Unit', { exact: true })).toHaveValue('GB');
    expect(api.state.specificationAttributes).toHaveLength(0);
    const key = form.getByLabelText('Key', { exact: true });
    await user.clear(key);
    await user.type(key, 'Bad key');
    expect(key.validity.patternMismatch).toBe(true);
    await user.selectOptions(form.getByLabelText('Specification example', { exact: true }), 'ram');
    await user.click(form.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.state.specificationAttributes).toMatchObject([{ categoryId: 1, key: 'ram', label: 'RAM',
        dataType: 'number', unit: 'GB', appliesTo: 'both', status: 'active' }]);
    await user.click(screen.getByRole('button', { name: 'Edit RAM', exact: true }));
    const edit = dialog('Edit Specification Attribute');
    expect(edit.getByLabelText('Category', { exact: true })).toBeDisabled();
    expect(edit.getByLabelText('Key', { exact: true })).toBeDisabled();
    await user.selectOptions(edit.getByLabelText('Status', { exact: true }), 'Inactive');
    await user.click(edit.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(api.state.specificationAttributes[0].status).toBe('inactive'));
});

it('prepopulates matching model defaults, saves asset overrides, reloads and resets to inheritance', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const monitor = await api.createMaster('categories', { code: 'MON', name: 'Monitor', status: 'active' });
    const processor = await api.createMaster('specificationAttributes', { categoryId: 1, key: 'processor',
        label: 'Processor', dataType: 'text', appliesTo: 'model', status: 'active' });
    const ram = await api.createMaster('specificationAttributes', { categoryId: 1, key: 'ram',
        label: 'RAM', unit: 'GB', dataType: 'number', appliesTo: 'both', required: true, status: 'active' });
    const os = await api.createMaster('specificationAttributes', { categoryId: 1, key: 'os',
        label: 'Operating System', dataType: 'text', appliesTo: 'asset', required: true, status: 'active' });
    const size = await api.createMaster('specificationAttributes', { categoryId: monitor.id, key: 'screen_size',
        label: 'Screen Size', unit: 'in', dataType: 'number', appliesTo: 'both', status: 'active' });
    await api.updateMaster('models', 3, { ...api.state.models[0],
        specifications: [{ attributeId: processor.id, value: 'Core i5' }, { attributeId: ram.id, value: '16' }] });
    const monitorModel = await api.createMaster('models', { name: 'Monitor fixture', manufacturerId: 2, categoryId: monitor.id,
        specifications: [{ attributeId: size.id, value: '27' }], status: 'active' });

    const user = userEvent.setup();
    const first = open(api, 'register');
    await user.click(await screen.findByRole('button', { name: 'Register Asset', exact: true }));
    const register = dialog('Register Asset');
    await selectModel(user, register, monitor.id, monitorModel.id);
    expect(register.getByLabelText('Screen Size (in)', { exact: true })).toHaveValue(27);
    expect(register.queryByLabelText('RAM (GB)', { exact: true })).toBeNull();
    await selectModel(user, register, 1, 3);
    expect(register.getByLabelText('Processor', { exact: true })).toBeDisabled();
    expect(register.getByLabelText('RAM (GB)', { exact: true })).toHaveValue(16);
    expect(register.queryByLabelText('Screen Size (in)', { exact: true })).toBeNull();
    await user.type(register.getByLabelText('Asset name', { exact: true }), 'SAMPLE specification laptop');
    await user.type(register.getByLabelText('Serial number', { exact: true }), 'DEMO-SPEC-LAPTOP');
    await user.selectOptions(register.getByLabelText('Location', { exact: true }), '4');
    fireEvent.change(register.getByLabelText('Notes', { exact: true }), { target: { value: '[SAMPLE DATA] Specification fixture.' } });
    await user.clear(register.getByLabelText('RAM (GB)', { exact: true }));
    await user.type(register.getByLabelText('RAM (GB)', { exact: true }), '32');
    await user.type(register.getByLabelText('Operating System', { exact: true }), 'Ubuntu 24.04');
    await user.click(register.getByRole('button', { name: 'Register Asset', exact: true }));
    await waitFor(() => expect(api.state.assets[0].specifications).toEqual([
        { attributeId: ram.id, value: '32' }, { attributeId: os.id, value: 'Ubuntu 24.04' },
    ]));
    expect(api.state.models[0].specifications).toContainEqual({ attributeId: ram.id, value: '16' });
    const code = api.state.assets[0].assetCode;
    first.unmount();

    open(api, 'register');
    await user.click(await screen.findByRole('button', { name: 'View ' + code, exact: true }));
    const view = dialog('SAMPLE specification laptop');
    expect(view.getByText('32 ? Asset-specific', { exact: true })).toBeVisible();
    expect(view.getByText('Core i5 ? Model default', { exact: true })).toBeVisible();
    await user.click(view.getByRole('button', { name: 'Close dialog', exact: true }));
    await user.click(screen.getByRole('button', { name: 'Edit ' + code, exact: true }));
    const edit = dialog('Edit Asset');
    await user.click(edit.getByRole('button', { name: 'Reset RAM to model default', exact: true }));
    expect(edit.getByLabelText('RAM (GB)', { exact: true })).toHaveValue(16);
    await user.click(edit.getByRole('button', { name: 'Save Changes', exact: true }));
    await waitFor(() => expect(api.state.assets[0].specifications).toEqual([{ attributeId: os.id, value: 'Ubuntu 24.04' }]));
});
