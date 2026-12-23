/**
 * The time the Ontology Doctor goes by: whether an acknowledgement is in force
 * (OD.11, #579), which check-up is due and how long ago one was triggered
 * (OD.13, #581). A token, so that a test can move it.
 */
export const DOCTOR_CLOCK = Symbol('DOCTOR_CLOCK');

export type DoctorClock = () => Date;

export const doctorClockProvider = { provide: DOCTOR_CLOCK, useValue: (() => new Date()) satisfies DoctorClock };
