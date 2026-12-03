import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Pencil, PowerOff } from 'lucide-react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ActionIconButton } from '../src/components/common/ActionIconButton.jsx';

describe('ActionIconButton', () => {
    it('renders icon only with an accessible name and a hover/focus tooltip', async () => {
        const user = userEvent.setup();
        const onClick = vi.fn();
        render(<ActionIconButton icon={Pencil} label="Edit" aria-label="Edit Design center" aria-haspopup="dialog" onClick={onClick}/>);
        const button = screen.getByRole('button', { name: 'Edit Design center' });
        expect(button).toHaveAttribute('aria-haspopup', 'dialog');
        expect(button).not.toHaveTextContent('Edit');
        expect(button.querySelector('svg')).toHaveAttribute('width', '18');

        await user.hover(button);
        expect(screen.getByRole('tooltip')).toHaveTextContent('Edit');
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

        await user.click(button);
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

        await user.tab();
        await user.tab({ shift: true });
        expect(button).toHaveFocus();
        expect(screen.getByRole('tooltip')).toHaveTextContent('Edit');
    });

    it('defaults the accessible name to the label and keeps disabled, loading and danger states', async () => {
        const onClick = vi.fn();
        const { rerender } = render(<ActionIconButton icon={PowerOff} label="Deactivate" tone="danger" disabled onClick={onClick}/>);
        const button = screen.getByRole('button', { name: 'Deactivate' });
        expect(button).toBeDisabled();
        expect(button).toHaveClass('action-icon-button--danger');

        rerender(<ActionIconButton icon={PowerOff} label="Deactivate" tone="danger" loading onClick={onClick}/>);
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('aria-busy', 'true');
        expect(button.querySelector('.action-icon-button__spinner')).toBeInTheDocument();
        await userEvent.click(button);
        expect(onClick).not.toHaveBeenCalled();
    });

    it('renders navigation actions as links', () => {
        render(<MemoryRouter><ActionIconButton icon={Pencil} label="Departments" to="/x" aria-label="View departments in Ops"/></MemoryRouter>);
        expect(screen.getByRole('link', { name: 'View departments in Ops' })).toHaveAttribute('href', '/x');
    });
});
