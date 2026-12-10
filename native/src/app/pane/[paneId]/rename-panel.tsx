import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { useInvokeMutation } from '@/daemon';
import { FocusScope } from '@/features/controller/FocusScope';
import { tabTitleError } from '@/features/terminal/tabActions';
import { Button, Sheet, TextField } from '@/ui';

/** Rename a tab: the computer's `panels:update`, as its own tab strip uses, so the name shows on every screen. */
function RenamePanelSheet() {
  const { panelId, title } = useLocalSearchParams<{ paneId: string; panelId: string; title?: string }>();
  const [name, setName] = useState(title ?? '');
  // Shown once Save is pressed, so an emptied field is not an error while it is being retyped.
  const [checked, setChecked] = useState(false);
  const rename = useInvokeMutation<[string, { title: string }]>('panels:update', { invalidates: ['panels:list'] });
  const invalid = tabTitleError(name);
  const save = () => {
    setChecked(true);
    if (invalid || rename.isPending) return;
    if (name.trim() === title) { router.back(); return; }
    rename.mutate([panelId, { title: name.trim() }], { onSuccess: () => router.back() });
  };
  const failure = !rename.isError ? null
    : rename.error instanceof RemoteUnconfirmedResultError ? 'The connection dropped before the computer answered. Check the tab: it may have been renamed.'
      : `The tab wasn’t renamed: ${rename.error instanceof Error ? rename.error.message : String(rename.error)}`;
  return (
    // Save sits under the field, not in the footer: the keyboard is up the whole time and would cover it there.
    <Sheet title="Rename tab" testID="rename-panel-sheet">
      <TextField
        testID="rename-panel-name"
        label="Tab name"
        value={name}
        onChangeText={next => { setName(next); rename.reset(); }}
        error={checked && invalid ? invalid : failure}
        editable={!rename.isPending}
        autoFocus
        selectTextOnFocus
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={save}
        maxLength={120}
      />
      <Button testID="rename-panel-save" title="Save" onPress={save} loading={rename.isPending} />
    </Sheet>
  );
}

/** A controller stays inside this sheet while it is open; B closes it. */
export default function RenamePanelSheetRoute() {
  return <FocusScope bare onBack={() => router.back()}><RenamePanelSheet /></FocusScope>;
}
