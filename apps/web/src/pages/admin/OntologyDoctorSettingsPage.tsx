import { OntologyDoctorSettingsForm } from '../../components/admin/OntologyDoctorSettingsForm';
import { SourceChangesGuardForm } from '../../components/admin/SourceChangesGuardForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/ontology-doctor`: the Doctor's switches, schedule and limits (OD.13, #581), and the Data Agent guard that follows it (OD.17, #585). */
export default function OntologyDoctorSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/ontology-doctor" width="default">
      {({ settings, disabled, save }) => (
        <>
          <OntologyDoctorSettingsForm settings={settings.ontologyDoctor} onSave={(next) => save('ontologyDoctor', next)} disabled={disabled} />
          <SourceChangesGuardForm
            settings={settings.dataAgent?.guards?.sourceChanges}
            // Only this guard: the API merges guards one by one over the stored ones.
            onSave={(sourceChanges) => save('dataAgent', { guards: { sourceChanges } })}
            disabled={disabled}
          />
        </>
      )}
    </SystemSettingsFrame>
  );
}
