import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import AdminParcelPanel from './AdminParcelPanel';

// First sample parcel of the mock API: CREATED and unassigned.
const PARCEL_ID = 'a0000000-0000-4000-8000-000000000001';

function renderPanel() {
  const onChanged = jest.fn();
  render(
    <MemoryRouter>
      <AdminParcelPanel parcelId={PARCEL_ID} onClose={jest.fn()} onChanged={onChanged} />
    </MemoryRouter>,
  );
  return onChanged;
}

describe('AdminParcelPanel', () => {
  it('offers to assign an unassigned parcel and to edit it', async () => {
    renderPanel();
    expect(await screen.findByRole('button', { name: /Assign to Courier/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Edit Parcel/ })).toBeEnabled();
    expect(screen.getByText('No courier is assigned yet.')).toBeInTheDocument();
  });

  it('adds a note', async () => {
    const onChanged = renderPanel();
    await userEvent.click(await screen.findByRole('tab', { name: /Notes/ }));

    await userEvent.type(screen.getByLabelText('Add a note'), 'Customer called about the time');
    await userEvent.click(screen.getByRole('button', { name: 'Add Note' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(
      await screen.findByText('Customer called about the time', { selector: 'p' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Add a note')).toHaveValue('');
  });

  it('lists the extra actions', async () => {
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: /More Actions/ }));

    expect(screen.getByRole('menuitem', { name: 'Download receipt (PDF)' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Copy tracking link' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Open public tracking page' })).toBeInTheDocument();
  });
});
