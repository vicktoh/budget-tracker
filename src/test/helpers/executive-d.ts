/** Reporting dataset for executive UI tests, from the shared reporting fixtures. */
import * as fx from "@/test/reporting-fixtures";
import type { ReportingDataset } from "@/lib/reporting/types";

export function executiveDataset(): ReportingDataset {
  return {
    funding: fx.fundingFixtures(),
    expenditure: fx.expenditureFixtures(),
    budgets: fx.budgetFixtures(),
    approvedBudgetLines: [],
    revenues: fx.revenueFixtures(),
    monthly: fx.monthlyFixtures(),
    aopActivities: fx.aopFixtures(),
    publications: [],
  } as unknown as ReportingDataset;
}

export const fixtures = fx;
