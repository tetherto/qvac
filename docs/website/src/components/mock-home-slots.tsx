'use client';
/**
 * MOCK: the notebook layout's sidebar slots with no sidebar drawn, for the
 * home. The provider, triggers, and hook stay, because the navbar uses them.
 */
import {
  SidebarCollapseTrigger,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from 'fumadocs-ui/layouts/notebook/slots/sidebar';

function NoSidebar() {
  return null;
}

export const HOME_SIDEBAR_SLOTS = {
  provider: SidebarProvider,
  root: NoSidebar,
  trigger: SidebarTrigger,
  collapseTrigger: SidebarCollapseTrigger,
  useSidebar,
};
