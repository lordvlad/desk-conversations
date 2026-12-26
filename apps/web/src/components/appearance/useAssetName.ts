import { useEffect, useState } from 'react';
import { assetName } from './assetActions';

/** Display name of a stored asset (`undefined` while loading or when it no longer exists). */
export function useAssetName(id: string): string | undefined {
  const [name, setName] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    setName(undefined);
    void assetName(id).then((n) => live && setName(n));
    return () => {
      live = false;
    };
  }, [id]);
  return name;
}
