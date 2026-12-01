import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EditParcelDialog from './EditParcelDialog';

const initial = {
  recipientName: 'Hassan Ali',
  recipientPhone: '+94 76 987 6543',
  contentDescription: 'Books',
  deliveryInstructions: '',
};

describe('EditParcelDialog', () => {
  it('saves the trimmed changes and closes', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();
    render(
      <EditParcelDialog trackingNumber="SD1" initial={initial} onSave={onSave} onClose={onClose} />,
    );

    const name = screen.getByLabelText(/Recipient name/);
    await userEvent.clear(name);
    await userEvent.type(name, '  Kamala Perera ');
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(onSave).toHaveBeenCalledWith({
      recipientName: 'Kamala Perera',
      recipientPhone: '+94 76 987 6543',
      contentDescription: 'Books',
      deliveryInstructions: '',
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('refuses an invalid phone number and shows a server error', async () => {
    const onSave = jest.fn().mockRejectedValue(new Error('x'));
    render(
      <EditParcelDialog
        trackingNumber="SD1"
        initial={initial}
        onSave={onSave}
        onClose={jest.fn()}
      />,
    );

    const phone = screen.getByLabelText(/Recipient phone/);
    await userEvent.clear(phone);
    await userEvent.type(phone, 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(screen.getByText('Enter a valid phone number')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();

    await userEvent.clear(phone);
    await userEvent.type(phone, '+94771234567');
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
