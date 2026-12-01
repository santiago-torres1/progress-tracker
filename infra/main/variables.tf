variable "aws_region" {
  description = "AWS region for all regional resources (ECR, Lambda, S3). CloudFront and IAM are global."
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  description = "Project slug used in resource names. Lowercase letters, digits, and hyphens (it becomes part of S3 bucket names)."
  type        = string
  default     = "progress-tracker"

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-32 chars of lowercase letters, digits, and hyphens, starting and ending with a letter or digit."
  }
}

variable "environment" {
  description = "Environment name, used in resource names and the Environment tag."
  type        = string
  default     = "alpha"

  validation {
    condition     = can(regex("^[a-z0-9]{1,12}$", var.environment))
    error_message = "environment must be 1-12 lowercase letters or digits."
  }
}

variable "github_repository" {
  description = "GitHub repository allowed to assume the deploy role, as owner/name. Case must match GitHub exactly, because the OIDC sub claim comparison is case-sensitive."
  type        = string
  default     = "santiago-torres1/progress-tracker"

  validation {
    condition     = can(regex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$", var.github_repository))
    error_message = "github_repository must look like owner/name (for example octocat/hello-world)."
  }
}

variable "github_owner_id" {
  description = "Numeric GitHub account ID of the repository owner. GitHub puts it in the immutable OIDC subject claim. Find it with: gh api repos/<owner>/<name> --jq .owner.id"
  type        = string
  default     = "114947035"

  validation {
    condition     = can(regex("^[0-9]+$", var.github_owner_id))
    error_message = "github_owner_id must be the numeric GitHub account ID (digits only)."
  }
}

variable "github_repository_id" {
  description = "Numeric GitHub repository ID. GitHub puts it in the immutable OIDC subject claim. Find it with: gh api repos/<owner>/<name> --jq .id"
  type        = string
  default     = "1370776563"

  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_id))
    error_message = "github_repository_id must be the numeric repository ID (digits only)."
  }
}

variable "github_branch" {
  description = "Branch whose push workflows may assume the deploy role."
  type        = string
  default     = "main"
}

variable "bootstrap_image_tag" {
  description = "ECR image tag used only when the Lambda function is first created. After that, CI owns the image (see lambda.tf)."
  type        = string
  default     = "bootstrap"
}

variable "lambda_memory_mb" {
  description = "Lambda memory in MB. CPU scales with memory."
  type        = number
  default     = 512

  validation {
    condition     = var.lambda_memory_mb >= 128 && var.lambda_memory_mb <= 10240
    error_message = "lambda_memory_mb must be between 128 and 10240."
  }
}

variable "lambda_timeout_seconds" {
  description = "Lambda timeout in seconds."
  type        = number
  default     = 10

  validation {
    condition     = var.lambda_timeout_seconds >= 1 && var.lambda_timeout_seconds <= 900
    error_message = "lambda_timeout_seconds must be between 1 and 900."
  }
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention for the Lambda log group. Without a retention setting, logs are kept (and billed) forever."
  type        = number
  default     = 14

  validation {
    condition     = contains([1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653], var.log_retention_days)
    error_message = "log_retention_days must be a retention value CloudWatch Logs accepts (e.g. 7, 14, 30, 90)."
  }
}

variable "create_github_oidc_provider" {
  description = "Create the GitHub Actions OIDC provider. An AWS account can have only ONE provider for token.actions.githubusercontent.com. If one already exists, set this to false and it will be looked up instead."
  type        = bool
  default     = true
}

# --- Spend ceiling: budget.tf, and reserved concurrency in lambda.tf -------------

variable "budget_alert_emails" {
  description = <<-EOT
    REQUIRED. Who the monthly budget (budget.tf) emails. There is deliberately no usable default: a budget that notifies nobody is not an alarm.
    Set it in infra/main/terraform.tfvars, which is gitignored. This repository is public, so an address never goes in a committed file:
      budget_alert_emails = ["you@your-domain"]
  EOT
  type        = list(string)
  # null rather than no default at all: an unset value then fails the plan
  # with the message below, instead of an interactive prompt that expects HCL
  # list syntax (or, with -input=false, a bare "No value for required
  # variable"). coalesce() below turns the null into an empty list.
  default = null

  validation {
    condition     = length(coalesce(var.budget_alert_emails, [])) > 0
    error_message = "budget_alert_emails is not set, so the budget would alert nobody. Put it in infra/main/terraform.tfvars (gitignored; this repository is public, so never in a committed file), e.g. budget_alert_emails = [\"you@your-domain\"]. See terraform.tfvars.example."
  }

  validation {
    condition     = length(coalesce(var.budget_alert_emails, [])) <= 10
    error_message = "budget_alert_emails can hold at most 10 addresses: AWS Budgets allows 10 email subscribers per notification."
  }

  validation {
    condition = alltrue([
      for address in coalesce(var.budget_alert_emails, []) :
      can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", address))
    ])
    error_message = "Every entry in budget_alert_emails must be one email address (name@domain.tld)."
  }

  # The example address in terraform.tfvars.example is on a reserved domain
  # (RFC 2606). Copying that file without editing it must fail here rather
  # than create a budget that mails a domain nobody reads.
  validation {
    condition = alltrue([
      for address in coalesce(var.budget_alert_emails, []) :
      !can(regex("(?i)@example\\.(com|net|org)$", address))
    ])
    error_message = "budget_alert_emails still holds the placeholder from terraform.tfvars.example. Replace it with an address somebody reads."
  }
}

variable "budget_name" {
  description = <<-EOT
    Leave unset on a fresh account: budget.tf creates "<project_name>-<environment>-monthly-cost".
    Set it to the EXACT name of a cost budget that already exists in this account (one made by hand in the console) and Terraform ADOPTS that budget, so the plan says "will be imported", instead of creating a second one alerting on the same spend.
    Keep it set afterwards. AWS cannot rename a budget, so changing or removing this replaces the budget.
  EOT
  type        = string
  default     = null

  validation {
    # AWS allows 1-100 characters and forbids ":" and "\". ":" also separates
    # the two halves of the import ID in budget.tf.
    condition     = var.budget_name == null || can(regex("^[^:\\\\]{1,100}$", var.budget_name))
    error_message = "budget_name must be 1-100 characters with no \":\" or \"\\\", exactly as the budget is named in the AWS console."
  }
}

variable "monthly_budget_usd" {
  description = "Monthly spend for the whole AWS account, in USD, that the budget (budget.tf) alerts against. Keep it well above a normal month's bill, so that every alert means something changed."
  type        = number
  default     = 5
  nullable    = false

  validation {
    condition     = var.monthly_budget_usd > 0
    error_message = "monthly_budget_usd must be greater than 0."
  }
}

variable "lambda_reserved_concurrency" {
  description = <<-EOT
    Reserved concurrency for the backend Lambda: the most copies of it that may run at once, which caps how fast abuse can spend money.
    -1 (the default, and the AWS provider's own default) reserves nothing, so the function shares the account's pool.
    0 throttles every invocation: the API answers nothing. It is the emergency stop.
    Any value from 1 up fails to apply until the account's Lambda "Concurrent executions" quota is raised above 10. README, "Spend ceiling", has the quota request and the number to use.
  EOT
  type        = number
  default     = -1
  nullable    = false

  validation {
    # The upper bound is a guard, not an AWS limit: past 100 this stops being
    # a ceiling worth the name for one small app. Raise it deliberately.
    condition = (
      var.lambda_reserved_concurrency == -1 ||
      (
        var.lambda_reserved_concurrency >= 0 &&
        var.lambda_reserved_concurrency <= 100 &&
        floor(var.lambda_reserved_concurrency) == var.lambda_reserved_concurrency
      )
    )
    error_message = "lambda_reserved_concurrency must be -1 (unreserved), 0 (throttle everything) or a whole number from 1 to 100."
  }
}
