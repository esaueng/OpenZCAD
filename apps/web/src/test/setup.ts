import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { setPersonalInfoVisible } from '../components/PersonalInfo';

// The geometry worker starts fetching the Remus binary as a kernel load
// begins; no unit suite has a server to fetch it from, nor wants it.
vi.mock('@openzcad/kernel-adapter/kernel-binary-prefetch', () => ({
  prefetchKernelBinary: () => undefined
}));

afterEach(() => {
  cleanup();
  setPersonalInfoVisible(false);
});
