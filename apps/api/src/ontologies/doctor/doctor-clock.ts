/** The time the Ontology Doctor judges an acknowledgement by (OD.11, #579). A token, so that a test can move it. */
export const DOCTOR_CLOCK = Symbol('DOCTOR_CLOCK');

export type DoctorClock = () => Date;

export const doctorClockProvider = { provide: DOCTOR_CLOCK, useValue: (() => new Date()) satisfies DoctorClock };
