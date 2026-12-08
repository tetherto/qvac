import { SiteLayout } from '@/components/mock-site-layout';

// MOCK: the chrome moved to `SiteLayout`, which the home shares.
export default function Layout({ children }: LayoutProps<'/'>) {
  return <SiteLayout>{children}</SiteLayout>;
}
