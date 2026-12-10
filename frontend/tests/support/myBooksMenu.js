// My Books keeps its secondary actions (Scan books, Import) in the ⋯ menu on the band: a popover on a wide screen, a sheet on a phone.
export async function openMyBooksMenu(page) {
  await page.getByRole("button", { name: "Options for My Books", exact: true }).click();
  return page.viewportSize().width <= 700 ? page.getByRole("dialog", { name: "My Books" }) : page.getByRole("menu", { name: "Options for My Books" });
}

export async function chooseFromMyBooksMenu(page, name) {
  const menu = await openMyBooksMenu(page);
  await menu.getByRole(page.viewportSize().width <= 700 ? "button" : "menuitem", { name }).click();
}
