/**
 * The colour behind a product's photo on the "colourful" product page.
 *
 * The shop can choose one for each product (`product.backdrop`). Until it does,
 * every product still gets a colour of its own, always the same one, worked
 * out from its id: the app shows it from the first moment, and two products
 * next to each other seldom look alike.
 */
export const HEX = /^#[0-9a-fA-F]{6}$/;

/** Light and lively, so the white shape and the dark buttons stand out on all of them. */
export const BACKDROPS = [
  "#8FE8BF", // mint
  "#A8D5FF", // sky
  "#FFC4DB", // pink
  "#CDC1FF", // lilac
  "#FFCBA6", // peach
  "#FFE07A", // yellow
  "#97E5EA", // aqua
  "#CBEB8B", // lime
  "#FFB9AE", // coral
  "#D6DCEC", // stone
];

export const autoBackdrop = (id) => {
  let h = 0x811c9dc5;
  for (const c of String(id)) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return BACKDROPS[h % BACKDROPS.length];
};

export const backdropOf = (product) => product.backdrop ?? autoBackdrop(product._id);
