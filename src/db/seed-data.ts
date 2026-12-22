export const SEED_SERVICES = [
  { id: 1, name: 'Service 1' },
  { id: 2, name: 'Service 2' },
  { id: 3, name: 'Service 3' },
] as const;

export const SEED_PROVIDERS = [
  { id: 1, name: 'Provider 1', email: 'provider1@example.test' },
  { id: 2, name: 'Provider 2', email: 'provider2@example.test' },
  { id: 3, name: 'Provider 3', email: 'provider3@example.test' },
  { id: 4, name: 'Provider 4', email: 'provider4@example.test' },
  { id: 5, name: 'Provider 5', email: 'provider5@example.test' },
  { id: 6, name: 'Provider 6', email: 'provider6@example.test' },
  { id: 7, name: 'Provider 7', email: 'provider7@example.test' },
  { id: 8, name: 'Provider 8', email: 'provider8@example.test' },
] as const;

/**
 * Mandatory and ordered optional pools per specification section 4:
 * Service 1: mandatory [1], optional [2, 3, 4], select 2
 * Service 2: mandatory [5], optional [6, 7, 8], select 2
 * Service 3: mandatory [1, 4], optional [2, 3, 5, 6, 7, 8], select 1
 */
export const SEED_MEMBERSHIPS: ReadonlyArray<{
  providerId: number;
  serviceId: number;
  mandatory: boolean;
  optionalOrder: number | null;
}> = [
  // Service 1
  { providerId: 1, serviceId: 1, mandatory: true, optionalOrder: null },
  { providerId: 2, serviceId: 1, mandatory: false, optionalOrder: 0 },
  { providerId: 3, serviceId: 1, mandatory: false, optionalOrder: 1 },
  { providerId: 4, serviceId: 1, mandatory: false, optionalOrder: 2 },
  // Service 2
  { providerId: 5, serviceId: 2, mandatory: true, optionalOrder: null },
  { providerId: 6, serviceId: 2, mandatory: false, optionalOrder: 0 },
  { providerId: 7, serviceId: 2, mandatory: false, optionalOrder: 1 },
  { providerId: 8, serviceId: 2, mandatory: false, optionalOrder: 2 },
  // Service 3
  { providerId: 1, serviceId: 3, mandatory: true, optionalOrder: null },
  { providerId: 4, serviceId: 3, mandatory: true, optionalOrder: null },
  { providerId: 2, serviceId: 3, mandatory: false, optionalOrder: 0 },
  { providerId: 3, serviceId: 3, mandatory: false, optionalOrder: 1 },
  { providerId: 5, serviceId: 3, mandatory: false, optionalOrder: 2 },
  { providerId: 6, serviceId: 3, mandatory: false, optionalOrder: 3 },
  { providerId: 7, serviceId: 3, mandatory: false, optionalOrder: 4 },
  { providerId: 8, serviceId: 3, mandatory: false, optionalOrder: 5 },
];

export const QUOTA_CAPACITY = 10;
export const QUOTA_PERIOD_DAYS = 30;
export const QUOTA_PERIOD_MS = QUOTA_PERIOD_DAYS * 24 * 60 * 60 * 1000;
export const RECIPIENTS_PER_LEAD = 3;
export const SYSTEM_LOCK_ID = 1;
