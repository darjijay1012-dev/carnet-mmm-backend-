import mongoose from "mongoose";
import Banner from "./offer.model.js";

/**
 * What is at the top of the app's home page right now.
 *
 * A banner comes in two layouts:
 *   picture – artwork the shop uploads, shown as a card under the search box;
 *   header  – the whole top of the page in one colour, with a heading, a
 *             button and a cut-out picture made of the banner's own words.
 *
 * The top can only look one way, so the first live banner decides: when it is
 * a header, that one is the top; otherwise all the live pictures are, as a
 * slideshow. The admin panel marks its list with the same function, so what it
 * calls "in the app now" is what the app shows.
 */

/**
 * Live right now: switched on, not deleted, already started and not yet ended.
 * An empty `startsAt`/`endsAt` means "from now" / "no end", which is what a
 * banner published without dates gets.
 *
 * sanitizeFilter wraps a raw `{ $gt }` in `$eq` (CastError), so operators here
 * are marked trusted.
 */
export const liveNow = (now) => ({
  isActive: true,
  deletedAt: null,
  $and: [
    { $or: [{ startsAt: null }, { startsAt: mongoose.trusted({ $lte: now }) }] },
    { $or: [{ endsAt: null }, { endsAt: mongoose.trusted({ $gt: now }) }] },
  ],
});

const inOrder = (filter) => Banner.find(filter).sort({ sortOrder: 1, createdAt: -1 }).lean();

/**
 * The banners for one slot, newest campaign first.
 *
 * A slot can hold a default banner — the evergreen artwork that keeps the slot
 * from ever being empty. It is shown only while no campaign is running, so
 * scheduling a festive banner takes the slot over for its dates and hands it
 * back on its own afterwards, with no admin action and no app release.
 *
 * `headers: false` is for app versions that cannot draw a header banner: for
 * them it does not exist, and the next one in line is shown.
 */
export const bannersFor = async (placement, now, { headers = true } = {}) => {
  const active = {
    ...liveNow(now),
    placement,
    // `$ne`: banners from before layouts existed have no such field.
    ...(headers ? {} : { layout: mongoose.trusted({ $ne: "header" }) }),
  };
  const campaigns = await inOrder({ ...active, isDefault: mongoose.trusted({ $ne: true }) });
  const live = campaigns.length ? campaigns : await inOrder({ ...active, isDefault: true });
  if (live[0]?.layout === "header") return [live[0]];
  return live.filter((b) => b.layout !== "header");
};
