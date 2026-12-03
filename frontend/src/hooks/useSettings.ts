import { useContext } from 'react';
import { SettingsContext, type SettingsContextValue } from '../context/settingsContextValue';

/** The public system settings (contact details, formats, parcel limits, maintenance mode). */
export function useSettings(): SettingsContextValue {
  return useContext(SettingsContext);
}

/** The company name from System Settings, so the brand follows what the admin saves. */
export function useCompanyName(): string {
  return useContext(SettingsContext).settings.companyName;
}
