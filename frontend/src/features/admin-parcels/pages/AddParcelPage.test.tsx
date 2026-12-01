import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { adminBookingApi } from '../../../api/parcels';
import { mockBookingApi } from '../../../api/mock/mockBookingApi';
import AddParcelPage from './AddParcelPage';
import ParcelListPage from './ParcelListPage';

describe('AddParcelPage', () => {
  it('asks for the customer and then shows the booking steps', () => {
    render(
      <MemoryRouter>
        <AddParcelPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Add Parcel' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Customer email/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to Parcels/ })).toHaveAttribute(
      'href',
      '/admin/parcels',
    );
  });

  it('uses the sample booking API in mock mode', () => {
    expect(adminBookingApi('ayesha@example.com')).toBe(mockBookingApi);
  });

  it('is opened from the Add Parcel button on the Parcels list', () => {
    render(
      <MemoryRouter>
        <ParcelListPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /Add Parcel/ })).toHaveAttribute(
      'href',
      '/admin/parcels/new',
    );
  });
});
