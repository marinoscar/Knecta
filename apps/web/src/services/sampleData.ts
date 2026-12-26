/** The sample data an administrator installs to try Knecta (#1007). */
import type { SampleDataView } from '../types/sampleData';
import { api } from './api';

export const getSampleData = (): Promise<SampleDataView> => api.get<SampleDataView>('/sample-data');

/** Starts the install, or goes on with what is missing; an installed and complete sample stays as it is. */
export const installSampleData = (): Promise<SampleDataView> => api.post<SampleDataView>('/sample-data/install');

export const removeSampleData = (): Promise<SampleDataView> => api.delete<SampleDataView>('/sample-data');
