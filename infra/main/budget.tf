# -----------------------------------------------------------------------------
# Spend ceiling, part 1 of 2: the alarm
#
# The Function URL is public (lambda.tf), so anyone with it can make this
# account spend money, and unbounded spend is the real vulnerability here
# (CLAUDE.md, "Security posture"). Two things bound it:
#
#   1. This budget. It stops nothing: it emails when the month's spend is
#      heading past var.monthly_budget_usd, so abuse is found within hours
#      rather than on the invoice. AWS refreshes budget data a few times a day
#      and billing data itself lags, so "within hours" is the honest promise.
#   2. The Lambda's reserved concurrency (lambda.tf), which caps how fast
#      anything can spend in those hours.
#
# It is a budget for the whole account, not for tagged resources: a cost
# filter would miss exactly the spend nobody expected.
#
# Recipients come from var.budget_alert_emails, which is set ONLY in the
# gitignored terraform.tfvars, because this repository is public. Budget
# emails need no confirmation click, unlike an SNS subscription.
# -----------------------------------------------------------------------------

locals {
  budget_name = coalesce(var.budget_name, "${local.name_prefix}-monthly-cost")
}

# Adopts a budget made by hand in the console instead of creating a second one
# alerting on the same spend, when var.budget_name names it. The for_each is
# what makes the import conditional: no elements when budget_name is unset (a
# fresh account simply creates the budget below), one when it is set. Once the
# budget is in state Terraform skips this block, so it is safe to leave here,
# but var.budget_name must stay set, because it is the budget's name.
import {
  for_each = var.budget_name == null ? toset([]) : toset([var.budget_name])
  to       = aws_budgets_budget.monthly_cost
  # The provider's import ID is AccountID:BudgetName.
  id = "${local.account_id}:${each.value}"
}

resource "aws_budgets_budget" "monthly_cost" {
  name         = local.budget_name
  budget_type  = "COST"
  time_unit    = "MONTHLY"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"

  # Gross cost: credits and refunds are not netted off. Usage paid for with
  # promotional or Free Tier credits is still usage, and an abuser burning
  # credits is the same abuse; netting them off would keep this budget at $0
  # until the credits ran out. Every other cost type keeps the provider's
  # default (unblended, tax and support included).
  cost_types {
    include_credit = false
    include_refund = false
  }

  # All three thresholds are percentages of limit_amount, so they follow it.

  # The earliest warning. AWS projects the month from the spend so far, so a
  # flood early in the month trips this long before the actual total reaches
  # the limit. Forecasts need weeks of billing history and can be withheld,
  # which is why it is not the only notification.
  notification {
    notification_type          = "FORECASTED"
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    subscriber_email_addresses = var.budget_alert_emails
  }

  # Half the month's budget actually spent. It depends on no forecast, and
  # with the limit well above a normal month it is already unusual.
  notification {
    notification_type          = "ACTUAL"
    comparison_operator        = "GREATER_THAN"
    threshold                  = 50
    threshold_type             = "PERCENTAGE"
    subscriber_email_addresses = var.budget_alert_emails
  }

  # The limit itself is crossed: real money beyond what was planned.
  notification {
    notification_type          = "ACTUAL"
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    subscriber_email_addresses = var.budget_alert_emails
  }
}
