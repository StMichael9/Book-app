// Realistic Bookvane sample data for the gallery. Covers are small drawn SVGs, so the gallery never makes a network request for art.
const art = (from, to) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="200" height="300" fill="url(#g)"/></svg>`)}`;

export const BOOKS = {
  hellbent: { id: 1, title: "Hellbent", authors: [{ id: 1, name: "Gregg Hurwitz" }], cover_image_url: art("#7a1f1f", "#2a0d0d") },
  ego: { id: 2, title: "Ego is the Enemy", authors: [{ id: 2, name: "Ryan Holiday" }], cover_image_url: null },
  wing: { id: 3, title: "Fourth Wing", authors: [{ id: 3, name: "Rebecca Yarros" }], cover_image_url: art("#2f4a6b", "#14201a") },
  piranesi: { id: 4, title: "Piranesi", authors: [{ id: 4, name: "Susanna Clarke" }], cover_image_url: null },
  thug: { id: 5, title: "The Hate U Give", authors: [{ id: 5, name: "Angie Thomas" }], cover_image_url: art("#b8862b", "#5a3a0a") },
};

export const PEOPLE = [{ name: "Sam", colour: "ink" }, { name: "Kamara", colour: "rust" }, { name: "Amara", colour: "sage" }, { name: "Jo", colour: "plum" }, { name: "Dee", colour: "mustard" }];
export const CLUB = "Thursday Book Club";
export const SPACING = [4, 8, 12, 16, 20, 24, 32, 40, 48, 64];

// Sample data for the page shapes.
export const SHAPE_BOOKS = [
  { id: 11, title: "Out of the Dark", authors: [{ id: 1, name: "Gregg Hurwitz" }], cover_image_url: null },
  { id: 12, title: "Into the Fire", authors: [{ id: 1, name: "Gregg Hurwitz" }], cover_image_url: null },
  { id: 13, title: "Things Fall Apart", authors: [{ id: 6, name: "Chinua Achebe" }], cover_image_url: null },
  { id: 14, title: "Circe", authors: [{ id: 7, name: "Madeline Miller" }], cover_image_url: null },
  { id: 15, title: "Red Queen", authors: [{ id: 8, name: "Victoria Aveyard" }], cover_image_url: null },
  { id: 16, title: "The Psychology of Money", authors: [{ id: 9, name: "Morgan Housel" }], cover_image_url: null },
];

// Fixture colours for the book hero and the club hero (a cover_color and a club colour).
export const BOOK_COLOUR = "#7a1f1f";
export const CLUB_COLOUR = "#2f4a6b";
