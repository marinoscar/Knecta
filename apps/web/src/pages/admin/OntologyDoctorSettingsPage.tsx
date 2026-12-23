import { OntologyDoctorSettingsForm } from '../../components/admin/OntologyDoctorSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/ontology-doctor`: the Doctor's switches, schedule and limits (OD.13, #581). */
export default function OntologyDoctorSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/ontology-doctor" width="default">
      {({ settings, disabled, save }) => (
        <OntologyDoctorSettingsForm settings={settings.ontologyDoctor} onSave={(next) => save('ontologyDoctor', next)} disabled={disabled} />
      )}
    </SystemSettingsFrame>
  );
}
