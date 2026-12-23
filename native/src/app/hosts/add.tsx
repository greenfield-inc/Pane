import { router } from 'expo-router';

import { goHome } from '@/features/app/goBack';
import { ConnectForm } from '@/features/pairing/ConnectForm';
import { Screen } from '@/ui';
import { FocusScope } from '@/features/controller/FocusScope';

function AddHostScreen() {
  return (
    <Screen scroll>
      {/* Home shows the new computer. Going back would show Add a computer, as if nothing had happened. */}
      <ConnectForm onPaired={goHome} />
    </Screen>
  );
}

/** A controller stays inside this screen while it is open; B closes it. */
export default function AddHostScreenRoute() {
  return <FocusScope onBack={() => router.back()}><AddHostScreen /></FocusScope>;
}
