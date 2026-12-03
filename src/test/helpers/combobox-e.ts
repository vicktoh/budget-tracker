import { fireEvent, screen } from "@testing-library/react";

/** Open the Combobox rendered with `id` and click the option named `label`. */
export function pickCombobox(id: string, label: string | RegExp) {
  fireEvent.click(document.getElementById(id)!);
  fireEvent.click(screen.getByRole("option", { name: label }));
}
