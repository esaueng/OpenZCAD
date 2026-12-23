import { isIosShell } from './nativeShell';

/**
 * Whether this copy of OpenZCAD may present Premium: the Free and Premium
 * comparison, a "See plans" invitation, a price or an upgrade button.
 *
 * Not in the iPhone and iPad app. Premium is sold only on the web, and the
 * App Store bars an app from pointing people at a payment route other than
 * Apple's in-app purchase (App Store Review Guidelines 3.1.1); an app that
 * serves a web account without in-app purchase may carry no call to buy
 * outside it (3.1.3(f)). A Premium account still gets its allowances in the
 * app, and Settings › Account still names the account's own plan: that is
 * the account's state, not an offer.
 */
export function presentsPlans(): boolean {
  return !isIosShell();
}
