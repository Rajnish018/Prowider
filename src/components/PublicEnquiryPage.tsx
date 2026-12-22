'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import type { ApiResponse, CreateLeadResult, ServiceItem } from '../types/api';

export function PublicEnquiryPage() {
  const router = useRouter();
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [servicesError, setServicesError] = useState<string | null>(null);

  const [customerName, setCustomerName] = useState('');
  const [mobile, setMobile] = useState('');
  const [city, setCity] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [description, setDescription] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitBanner, setSubmitBanner] = useState<
    | { kind: 'ALLOCATED'; leadId: string; message: string }
    | { kind: 'PENDING'; leadId: string; message: string }
    | { kind: 'DUPLICATE'; message: string }
    | { kind: 'ERROR'; message: string }
    | null
  >(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/services', { signal: controller.signal, cache: 'no-store' })
      .then((res) => res.json() as Promise<ApiResponse<{ services: ServiceItem[] }>>)
      .then((payload) => {
        if (payload.ok) {
          setServices(payload.data.services);
          setServicesError(null);
        } else {
          setServicesError(payload.error.message);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setServicesError('Unable to load available services. Please refresh and try again.');
      });
    return () => controller.abort();
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;

    setFieldErrors({});
    setSubmitBanner(null);

    const parsedServiceId = serviceId === '' ? NaN : Number(serviceId);
    const localErrors: Record<string, string> = {};
    if (customerName.trim().length < 2) {
      localErrors.customerName = 'Customer name must be at least 2 characters.';
    }
    if (mobile.replace(/\D/g, '').length < 7) {
      localErrors.mobile = 'Enter a valid phone number.';
    }
    if (city.trim().length < 2) {
      localErrors.city = 'City must be at least 2 characters.';
    }
    if (!Number.isInteger(parsedServiceId) || parsedServiceId < 1) {
      localErrors.serviceId = 'Please choose a service before submitting.';
    }
    if (description.trim().length < 10) {
      localErrors.description = 'Description must be at least 10 characters.';
    }
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          customerName: customerName.trim(),
          mobile: mobile.trim(),
          city: city.trim(),
          serviceId: parsedServiceId,
          description: description.trim(),
        }),
      });

      const payload = (await response.json()) as ApiResponse<CreateLeadResult>;

      if (!response.ok || !payload.ok) {
        if (!payload.ok && payload.error.fieldErrors) {
          setFieldErrors(payload.error.fieldErrors);
        }
        if (response.status === 409) {
          setSubmitBanner({
            kind: 'DUPLICATE',
            message:
              !payload.ok
                ? payload.error.message
                : 'An enquiry already exists for this mobile number and service.',
          });
        } else {
          setSubmitBanner({
            kind: 'ERROR',
            message: !payload.ok
              ? payload.error.message
              : 'Could not submit enquiry. Please check your details and try again.',
          });
        }
        return;
      }

      setSubmitBanner({
        kind: payload.data.status,
        leadId: payload.data.leadId,
        message: payload.data.message,
      });

      setCustomerName('');
      setMobile('');
      setCity('');
      setServiceId('');
      setDescription('');
    } catch {
      setSubmitBanner({
        kind: 'ERROR',
        message:
          'Network error while submitting. If your enquiry was already saved, retrying will safely report a duplicate without creating another record.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="max-w-[1120px] mx-auto px-4 sm:px-6 py-10 sm:py-14">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
        {/* Left editorial overview */}
        <section className="lg:col-span-5 space-y-6">
          <div className="space-y-3">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-tight text-balance">
              Request a service quotation
            </h1>
            <p className="text-base text-slate-600 leading-relaxed max-w-[46ch]">
              Submit your requirement once. Prowider routes each enquiry atomically to three
              eligible service providers using mandatory assignments, persistent rotation, and
              monthly quota caps.
            </p>
          </div>

          <div className="border-t border-slate-200 pt-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Distribution rules</h2>
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between gap-4 border-b border-slate-200/80 pb-3">
                <dt className="text-slate-600">Service 1</dt>
                <dd className="text-slate-900 font-medium text-right">
                  P1 mandatory · 2 rotating from P2, P3, P4
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-slate-200/80 pb-3">
                <dt className="text-slate-600">Service 2</dt>
                <dd className="text-slate-900 font-medium text-right">
                  P5 mandatory · 2 rotating from P6, P7, P8
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-slate-200/80 pb-3">
                <dt className="text-slate-600">Service 3</dt>
                <dd className="text-slate-900 font-medium text-right">
                  P1, P4 mandatory · 1 rotating from P2, P3, P5–P8
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-600">Monthly quota</dt>
                <dd className="text-slate-900 font-medium tabular-nums text-right">
                  10 leads per provider · shared across services
                </dd>
              </div>
            </dl>
          </div>

          <div className="pt-2">
            <button
              type="button"
              onClick={() => router.push('/dashboard')}
              className="text-sm font-medium text-blue-700 hover:text-blue-900 underline underline-offset-4 cursor-pointer"
            >
              Open admin dashboard
            </button>
          </div>
        </section>

        {/* Right enquiry form */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 sm:p-8">
          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-slate-900">Enquiry details</h2>
              <p className="text-sm text-slate-500">
                Duplicate submissions for the same mobile number and service are rejected.
              </p>
            </div>

            {servicesError && (
              <div className="flex items-start gap-2.5 p-3.5 text-sm text-red-800 bg-red-50 border border-red-200 rounded-md">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{servicesError}</span>
              </div>
            )}

            {submitBanner && submitBanner.kind === 'ALLOCATED' && (
              <div
                role="status"
                className="flex items-start gap-2.5 p-4 text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-md"
              >
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-700" />
                <div className="space-y-1">
                  <p className="font-semibold">Enquiry allocated</p>
                  <p>{submitBanner.message}</p>
                  <p className="text-xs font-mono text-emerald-800 tabular-nums">
                    Reference: {submitBanner.leadId}
                  </p>
                </div>
              </div>
            )}

            {submitBanner && submitBanner.kind === 'PENDING' && (
              <div
                role="status"
                className="flex items-start gap-2.5 p-4 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-md"
              >
                <Clock className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
                <div className="space-y-1">
                  <p className="font-semibold">Enquiry saved as pending</p>
                  <p>{submitBanner.message}</p>
                  <p className="text-xs font-mono text-amber-800 tabular-nums">
                    Reference: {submitBanner.leadId}
                  </p>
                </div>
              </div>
            )}

            {submitBanner && (submitBanner.kind === 'DUPLICATE' || submitBanner.kind === 'ERROR') && (
              <div
                role="alert"
                className={`flex items-start gap-2.5 p-4 text-sm rounded-md border ${
                  submitBanner.kind === 'DUPLICATE'
                    ? 'text-amber-900 bg-amber-50 border-amber-200'
                    : 'text-red-900 bg-red-50 border-red-200'
                }`}
              >
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    {submitBanner.kind === 'DUPLICATE' ? 'Duplicate enquiry' : 'Submission failed'}
                  </p>
                  <p>{submitBanner.message}</p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="customerName" className="block text-sm font-medium text-slate-800 mb-1.5">
                  Customer name
                </label>
                <input
                  id="customerName"
                  name="customerName"
                  type="text"
                  autoComplete="name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Aarav Sharma"
                  aria-invalid={Boolean(fieldErrors.customerName)}
                  className="w-full h-11 px-3.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 transition-colors"
                />
                {fieldErrors.customerName && (
                  <p className="mt-1.5 text-xs text-red-700">{fieldErrors.customerName}</p>
                )}
              </div>

              <div>
                <label htmlFor="mobile" className="block text-sm font-medium text-slate-800 mb-1.5">
                  Mobile number
                </label>
                <input
                  id="mobile"
                  name="mobile"
                  type="tel"
                  autoComplete="tel"
                  value={mobile}
                  inputMode="tel"
                  onChange={(e) => {
                    const sanitized = e.target.value
                      .replace(/[^\d+]/g, '')
                      .replace(/(?!^)\+/g, '')
                      .slice(0, 16);
                    setMobile(sanitized);
                  }}
                  placeholder="+91 9876543210"
                  aria-invalid={Boolean(fieldErrors.mobile)}
                  className="w-full h-11 px-3.5 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 transition-colors"
                />
                <p className="mt-1 text-xs text-slate-500">Numbers only; include country code for international numbers</p>
                {fieldErrors.mobile && (
                  <p className="mt-1 text-xs text-red-700">{fieldErrors.mobile}</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="city" className="block text-sm font-medium text-slate-800 mb-1.5">
                  City
                </label>
                <input
                  id="city"
                  name="city"
                  type="text"
                  autoComplete="address-level2"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Surat"
                  aria-invalid={Boolean(fieldErrors.city)}
                  className="w-full h-11 px-3.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 transition-colors"
                />
                {fieldErrors.city && (
                  <p className="mt-1.5 text-xs text-red-700">{fieldErrors.city}</p>
                )}
              </div>

              <div>
                <label htmlFor="serviceId" className="block text-sm font-medium text-slate-800 mb-1.5">
                  Service
                </label>
                <select
                  id="serviceId"
                  name="serviceId"
                  value={serviceId}
                  onChange={(e) => setServiceId(e.target.value)}
                  aria-invalid={Boolean(fieldErrors.serviceId)}
                  className="w-full h-11 px-3 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 transition-colors"
                >
                  <option value="">Select a service</option>
                  {services.map((svc) => (
                    <option key={svc.id} value={String(svc.id)}>
                      {svc.name}
                    </option>
                  ))}
                </select>
                {fieldErrors.serviceId && (
                  <p className="mt-1.5 text-xs text-red-700">{fieldErrors.serviceId}</p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="description" className="block text-sm font-medium text-slate-800 mb-1.5">
                Requirement description
              </label>
              <textarea
                id="description"
                name="description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe your service need, preferred schedule, and key details."
                aria-invalid={Boolean(fieldErrors.description)}
                className="w-full p-3.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 transition-colors resize-y"
              />
              <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
                <span>{fieldErrors.description ? <span className="text-red-700">{fieldErrors.description}</span> : 'Minimum 10 characters'}</span>
                <span className="font-mono tabular-nums">{description.trim().length}/1000</span>
              </div>
            </div>

            <div className="pt-1 flex items-center justify-between gap-4">
              <p className="text-xs text-slate-500">Use synthetic demo data only.</p>
              <button
                type="submit"
                disabled={submitting}
                className="px-6 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {submitting ? 'Submitting...' : 'Submit enquiry'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </main>
  );
}
