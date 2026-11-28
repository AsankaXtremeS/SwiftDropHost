import { render, screen } from '@testing-library/react';
import SetupStepsPanel from './SetupStepsPanel';

describe('SetupStepsPanel', () => {
  it('renders numbered setup guidance and a curl example for this site', () => {
    render(<SetupStepsPanel />);

    expect(screen.getByRole('heading', { name: 'Set up your integration' })).toBeInTheDocument();
    expect(screen.getByText('Create an API key')).toBeInTheDocument();
    expect(screen.getByText('Configure a webhook')).toBeInTheDocument();
    expect(screen.getByText('Create an order')).toBeInTheDocument();
    expect(screen.getByText(/X-API-Key: your-api-key/)).toBeInTheDocument();
    expect(
      screen.getByText(/curl -X POST http:\/\/localhost\/api\/v1\/orders/),
    ).toBeInTheDocument();
    // Swagger UI is a dev-profile feature: production builds (IS_DEV false) don't link to it.
    expect(
      screen.queryByRole('link', { name: /Swagger API documentation/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Never expose your API key/)).toBeInTheDocument();
  });
});
