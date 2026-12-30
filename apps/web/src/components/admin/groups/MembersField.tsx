import { Autocomplete, Chip, TextField } from '@mui/material';
import { useState } from 'react';

import { PrincipalAvatar } from '../../access/PrincipalParts';
import { SEARCH_PROPS, noOptionsText, useSubjectSearch } from '../../access/SubjectSearch';
import { searchPeople, type AccessSubject } from '../../../services/access';
import { GROUP_MEMBERS_MAX } from '../../../services/groups';

/** The people of a group: found by name or email, shown as chips. */
export function MembersField({ value, onChange, disabled = false }: { value: AccessSubject[]; onChange: (members: AccessSubject[]) => void; disabled?: boolean }) {
  const [text, setText] = useState('');
  const full = value.length >= GROUP_MEMBERS_MAX;
  const { search, found } = useSubjectSearch(text, searchPeople, !full);
  const offered = found.filter((person) => !value.some((member) => member.id === person.id));

  return (
    <Autocomplete
      multiple
      disableClearable
      disabled={disabled}
      options={offered}
      value={value}
      onChange={(_, members) => onChange(members)}
      inputValue={text}
      onInputChange={(_, next) => setText(next)}
      {...SEARCH_PROPS}
      loading={search.state === 'searching'}
      noOptionsText={full ? `A group has at most ${GROUP_MEMBERS_MAX} members.` : noOptionsText(search, found.length > 0, 'Already a member.', 'No person found.')}
      renderTags={(members, tagProps) =>
        members.map((member, index) => {
          const { key: _key, ...props } = tagProps({ index });
          return <Chip {...props} key={member.id} variant="outlined" avatar={<PrincipalAvatar name={member.name} size={24} />} label={member.name} sx={{ minHeight: { xs: 40, sm: 32 } }} />;
        })
      }
      renderInput={(params) => (
        <TextField
          {...params}
          label="Members"
          placeholder={value.length === 0 ? 'Name or email' : undefined}
          helperText="Members get everything that is shared with the group. You can change them later."
        />
      )}
    />
  );
}
