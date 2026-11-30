import KeetRoomModalMount from '@/components/keet-modal';
import {
  AskAIShell,
} from '@/components/ask-ai';

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <>
      {children}
      <AskAIShell />
      <KeetRoomModalMount />
    </>
  );
}
