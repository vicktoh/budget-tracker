/** Reference data fixtures shared by the expenditure UI tests. */
export const EXP_MDAS = [
  { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
  { id: "mda-b", name: "MDA Beta", abbreviation: null },
];
export const EXP_PROGRAMMES = [
  { id: "prog-1", name: "Malaria" },
  { id: "prog-other", name: "Other" },
];
export const EXP_CATEGORIES = [
  { id: "cat-drugs", name: "Drugs" },
  { id: "cat-capital", name: "Capital expenditure" },
  { id: "cat-overhead", name: "Overhead / running costs" },
];
export const EXP_ITEMS = [
  { id: "item-acts", name: "ACTs", expenditure_category_id: "cat-drugs" },
  { id: "item-generic", name: "Generic item", expenditure_category_id: null },
  { id: "item-build", name: "Building", expenditure_category_id: "cat-capital" },
];
export const EXP_PAYMENT_METHODS = [
  { id: "pay-bank", name: "Bank transfer" },
  { id: "pay-other", name: "Other" },
];
export const EXP_FUNDING_SOURCES = [
  { id: "src-state", name: "Kano State Govt Budget Release" },
  { id: "src-donor", name: "Donor" },
  { id: "src-unspec", name: "Unspecified" },
];
export const EXP_LGAS = [
  { id: "lga-1", name: "Gwale" },
  { id: "lga-2", name: "Nassarawa" },
];
export const EXP_FACILITIES = [
  { id: "fac-1", name: "Gwale PHC", lga_id: "lga-1", facility_type: "PHC" },
  { id: "fac-2", name: "Nassarawa PHC", lga_id: "lga-2", facility_type: "PHC" },
];
export const EXP_AOP = [
  {
    id: "aop-1",
    activity_code: "AOP-01",
    description: "Bed nets",
    mda_id: "mda-a",
    fiscal_year: 2026,
  },
  {
    id: "aop-2",
    activity_code: "AOP-02",
    description: "Other MDA",
    mda_id: "mda-b",
    fiscal_year: 2026,
  },
];
export const EXP_BUDGET_LINES = [
  {
    id: "line-1",
    mda_id: "mda-a",
    fiscal_year: 2026,
    budget_class: "capital" as const,
    economic_code: "23010101",
    economic_description: "Construction",
    project_description: "Build Gwale PHC",
    approved_amount: 1000,
  },
  {
    id: "line-2",
    mda_id: "mda-a",
    fiscal_year: 2026,
    budget_class: "overhead" as const,
    economic_code: "22020101",
    economic_description: "Fuel",
    project_description: null,
    approved_amount: 5000,
  },
];
