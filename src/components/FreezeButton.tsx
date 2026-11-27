import { useMutation, useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import Button from './buttons/Button';
import { PauseIcon } from './ui/Icons';

export default function FreezeButton() {
  const stopAllowed = useQuery(api.testing.stopAllowed) ?? false;
  const defaultWorld = useQuery(api.world.defaultWorldStatus);

  const frozen = defaultWorld?.status === 'stoppedByDeveloper';

  const unfreeze = useMutation(api.testing.resume);
  const freeze = useMutation(api.testing.stop);

  const flipSwitch = async () => {
    if (frozen) {
      console.log('Unfreezing');
      await unfreeze();
    } else {
      console.log('Freezing');
      await freeze();
    }
  };

  return !stopAllowed ? null : (
    <>
      <Button
        onClick={flipSwitch}
        title={
          frozen
            ? 'Resume the world'
            : 'Pause the world (people finish what they are doing, then stop)'
        }
        icon={<PauseIcon paused={frozen} className="w-[18px] h-[18px]" />}
        pressed={frozen}
      >
        {frozen ? 'Resume' : 'Pause'}
      </Button>
    </>
  );
}
