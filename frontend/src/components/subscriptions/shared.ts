/** Small helpers shared by the Subscriptions page's parts. */
import { formatMinor } from "../../lib/money";
import { today } from "../../lib/period";

export const money = (n: number) => formatMinor(n, "USD");

/** Today's local date (not the UTC one, which is already tomorrow on a US evening). */
export const todayDay = () => today();
