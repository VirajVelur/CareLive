// Fills a fresh database with the session 5 demo: one patient, two caregivers, three medications.
// Demo data only (made-up people). Run: npm run seed   (this wipes data/carelive.db)
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { Care } from './care.js';

export const DEMO_PASSWORD = 'carelive-demo-2026';   // test password for both demo accounts
export const DEMO = { lead: 'asha@example.com', helper: 'ben@example.com' };

export function seed(dbFile) {
  if (dbFile !== ':memory:') for (const ext of ['', '-wal', '-shm']) rmSync(dbFile + ext, { force: true });
  const db = openDb(dbFile);
  const care = Care(db);
  const asha = care.signup({ name: 'Asha', email: DEMO.lead, password: DEMO_PASSWORD });
  const ben = care.signup({ name: 'Ben', email: DEMO.helper, password: DEMO_PASSWORD });
  const pid = care.createPatient(asha, { name: 'Margaret', notes: 'Example patient. Takes pills with breakfast; prefers water, not juice.' });
  care.invite(asha, pid, { email: ben.email });

  const donepezil = care.addMedication(asha, pid, { name: 'Donepezil', dose: '10 mg', instructions: 'One tablet. Every 24 hours from the last dose.', schedule_type: 'interval', interval_hours: 24, anchor_time: '08:00', supply: 30 });
  const metformin = care.addMedication(asha, pid, { name: 'Metformin', dose: '500 mg', instructions: 'With food.', schedule_type: 'fixed', times: ['08:00', '20:00'], supply: 9 });
  care.addMedication(asha, pid, { name: 'Lisinopril', dose: '10 mg', instructions: 'Check blood pressure first if dizzy.', schedule_type: 'fixed', times: ['09:00'], supply: 60 });

  // Yesterday: Donepezil was given an hour early (07:00), so today's dose is due at 07:00, not 08:00.
  const y = new Date(); y.setDate(y.getDate() - 1);
  const at = (h, m = 0) => { const d = new Date(y); d.setHours(h, m, 0, 0); return d.toISOString(); };
  db.prepare(`INSERT INTO administrations (patient_id, medication_id, scheduled_for, given_at, given_by, recorded_by, via, notes, created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`).run(pid, donepezil.id, at(7), at(7), ben.id, ben.id, 'app', 'Given early before Ben left for work.', at(7, 1));
  for (const [t, who] of [[8, ben], [20, asha]]) {
    db.prepare(`INSERT INTO administrations (patient_id, medication_id, scheduled_for, given_at, given_by, recorded_by, via, notes, created_at)
                VALUES (?,?,?,?,?,?,?,?,?)`).run(pid, metformin.id, at(t), at(t, 5), who.id, who.id, 'app', '', at(t, 6));
  }
  care.updatePatient(asha, pid, { doctor_name: 'Dr. Rao (neurology)', doctor_phone: '555-0142', care_notes: 'Allergic to penicillin. Uses a walker at night.' });
  const visit = new Date(); visit.setDate(visit.getDate() + 3); visit.setHours(10, 30, 0, 0);
  care.saveAppointment(asha, pid, { title: 'Neurologist: Dr. Rao', starts_at: visit.toISOString(), duration_min: 45, location: 'Memory Care Clinic, 2nd floor', notes: 'Bring the symptom log and medication list.', escort_email: ben.email });
  care.logSymptom(ben, pid, { symptom: 'More confused in the evening', severity: 'mild', notes: 'Asked about her sister twice after dinner.' }, 'app');
  care.startShift(asha, pid, { hours: 8 });
  db.close();
  return { pid };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.env.CARELIVE_DB || join(dirname(fileURLToPath(import.meta.url)), 'data', 'carelive.db');
  seed(file);
  console.log(`Seeded ${file}\nDemo logins (password "${DEMO_PASSWORD}"): ${DEMO.lead} (team lead, on duty) and ${DEMO.helper}`);
}
