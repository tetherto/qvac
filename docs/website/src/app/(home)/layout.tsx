import { SiteLayout } from '@/components/mock-site-layout';

// MOCK: the home keeps the two-layer navbar and the footer, with no sidebar.
export default function HomeLayout({ children }: LayoutProps<'/'>) {
  return <SiteLayout home>{children}</SiteLayout>;
}
