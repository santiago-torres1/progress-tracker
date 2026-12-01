# -----------------------------------------------------------------------------
# GitHub Actions -> AWS via OIDC, READ-ONLY: the role terraform-plan.yml assumes
# to run `terraform plan` against this root. Nothing assumes it to apply.
#
# Why a second role, rather than widening the deploy role or letting CI apply:
#   - The deploy role is deliberately narrow (github_oidc.tf). Planning has to
#     READ every resource in this root. Applying would have to WRITE them, IAM
#     included, so an apply role could rewrite its own trust policy.
#   - A plan that destroys or replaces must be read by a human before it runs.
#     CI reports what would change; a human with admin credentials applies.
#
# What it can do: the Get/List/Describe calls `terraform plan` makes to refresh
# each resource below, scoped to that resource, and read the CURRENT state file.
# It cannot write anything, cannot read old state versions (a secret that used
# to be on the Lambda is in them), and cannot take the state lock: the workflow
# plans with -lock=false. Every action below was taken from the read path of the
# AWS provider version in .terraform.lock.hcl, and of the S3 backend.
#
# Keep it in step with this root. A resource added to infra/main needs its read
# actions added here IN THE SAME PULL REQUEST; otherwise, once a human applies
# that pull request, every plan fails with AccessDenied naming the missing
# action. A provider upgrade can add a read call the same way.
# -----------------------------------------------------------------------------

data "aws_partition" "current" {}

locals {
  partition = data.aws_partition.current.partition

  # The remote state, named as infra/bootstrap names it (infra/bootstrap/main.tf)
  # and keyed as in backend.hcl.example. .github/workflows/terraform-plan.yml
  # builds the same three names to initialise the backend: change both together.
  terraform_state_bucket_arn = "arn:${local.partition}:s3:::${var.project_name}-tfstate-${local.account_id}"
  terraform_state_key        = "main/terraform.tfstate"
  # Assumes infra/bootstrap ran in the same region as this root, as the README's
  # setup does.
  terraform_lock_table_arn = "arn:${local.partition}:dynamodb:${var.aws_region}:${local.account_id}:table/${var.project_name}-tflock"

  # The immutable subject prefix the deploy role's claim starts with
  # (github_oidc.tf): repo:OWNER@OWNER_ID/NAME@REPO_ID
  github_oidc_repo = format(
    "repo:%s@%s/%s@%s",
    local.github_owner_name,
    var.github_owner_id,
    local.github_repo_name,
    var.github_repository_id,
  )

  github_plan_oidc_subs = [
    # Every run of this repository's workflows triggered by a pull request. The
    # claim names no branch. GitHub gives pull requests from forks no OIDC token
    # and no secrets, so this means pull requests from branches of this
    # repository, i.e. from anyone with write access to it.
    "${local.github_oidc_repo}:pull_request",
    # The nightly drift check (schedule) and workflow_dispatch on main. The same
    # claim the deploy role trusts: what separates the two roles is what they
    # may do, not who may assume them.
    local.github_oidc_sub,
  ]
}

# --- Plan role: trust policy --------------------------------------------------

data "aws_iam_policy_document" "github_actions_plan_assume_role" {
  statement {
    sid     = "GitHubActionsOIDCPullRequestsAndMain"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Exact matches, no wildcards; either value is accepted. Pushes to other
    # branches, tags, and jobs that set `environment:` (whose claim ends in
    # :environment:NAME) cannot assume this role.
    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:sub"
      values   = local.github_plan_oidc_subs
    }
  }
}

resource "aws_iam_role" "github_actions_plan" {
  name                 = "${local.name_prefix}-github-actions-plan"
  description          = "Read-only. Assumed by GitHub Actions (OIDC) to run terraform plan on infra/main for pull requests and the nightly drift check on ${var.github_repository}. Never applies."
  assume_role_policy   = data.aws_iam_policy_document.github_actions_plan_assume_role.json
  max_session_duration = 3600
}

# --- Plan role: permissions -----------------------------------------------------
# Reads only. No Put/Create/Update/Delete/Tag action, no s3:GetObject on the
# frontend's files, no ECR image pulls, no CloudWatch log events. Resource "*"
# appears only for List calls that AWS does not scope to a resource.

data "aws_iam_policy_document" "github_actions_plan" {
  # --- Terraform state ---------------------------------------------------------

  # The current state file and nothing else. HeadObject and GetObject both need
  # only s3:GetObject. There is deliberately no s3:ListBucket: the S3 backend
  # lists the bucket only to find workspaces other than "default", and treats
  # AccessDenied there as "default is the only one", which it is here. Without
  # it, a wrong bucket or key fails the plan instead of planning against an
  # empty state.
  statement {
    sid       = "ReadCurrentStateOnly"
    actions   = ["s3:GetObject"]
    resources = ["${local.terraform_state_bucket_arn}/${local.terraform_state_key}"]
  }

  # Older versions of the state hold the Supabase service-role key that used to
  # be on the Lambda (lambda.tf). s3:GetObject cannot fetch them: a request
  # naming a versionId needs s3:GetObjectVersion. This Deny keeps it that way if
  # anything broader is ever attached to this role. It is a Deny, so the
  # wildcard can only narrow access.
  statement {
    sid    = "NeverReadOldStateVersions"
    effect = "Deny"
    actions = [
      "s3:GetObjectVersion*",
      "s3:ListBucketVersions",
    ]
    resources = [
      local.terraform_state_bucket_arn,
      "${local.terraform_state_bucket_arn}/*",
    ]
  }

  # The S3 backend checks the state it downloaded against the MD5 digest it
  # keeps in the lock table. Read only: the workflow plans with -lock=false, so
  # it never writes a lock (PutItem/DeleteItem are not granted).
  statement {
    sid       = "ReadStateDigest"
    actions   = ["dynamodb:GetItem"]
    resources = [local.terraform_lock_table_arn]
  }

  # --- ecr.tf ----------------------------------------------------------------

  # Configuration and tags only. Pulling images (BatchGetImage,
  # GetDownloadUrlForLayer) is not granted.
  statement {
    sid = "RefreshEcrRepository"
    actions = [
      "ecr:DescribeRepositories", # aws_ecr_repository
      "ecr:ListTagsForResource",  # its tags
      "ecr:GetLifecyclePolicy",   # aws_ecr_lifecycle_policy
    ]
    resources = [aws_ecr_repository.backend.arn]
  }

  # --- lambda.tf ---------------------------------------------------------------

  # GetFunction returns the configuration, tags and reserved concurrency in one
  # call, including the environment deploy.yml sets: never put a secret there
  # (it reaches state anyway; lambda.tf says why).
  statement {
    sid = "RefreshLambdaFunction"
    actions = [
      "lambda:GetFunction",            # aws_lambda_function
      "lambda:ListVersionsByFunction", # its version and qualified_arn
      "lambda:GetFunctionUrlConfig",   # aws_lambda_function_url
    ]
    resources = [aws_lambda_function.backend.arn]
  }

  # The provider finds a log group with DescribeLogGroups, a list call that AWS
  # authorises against every log group in the account and region, so it cannot
  # be narrowed to one group. It returns names and settings, never log events.
  statement {
    sid       = "FindLogGroup"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["arn:${local.partition}:logs:${var.aws_region}:${local.account_id}:log-group:*"]
  }

  # Both ARN forms (with and without the ":*" suffix) name the same group.
  statement {
    sid     = "ReadLogGroupTags"
    actions = ["logs:ListTagsForResource"]
    resources = [
      aws_cloudwatch_log_group.lambda.arn,
      "${aws_cloudwatch_log_group.lambda.arn}:*",
    ]
  }

  # --- frontend.tf ------------------------------------------------------------

  # aws_s3_bucket reads every bucket-level setting, including the deprecated
  # inline ones this root does not use, and fails on AccessDenied from any of
  # them. Bucket settings only: no object is read.
  statement {
    sid = "RefreshFrontendBucket"
    actions = [
      "s3:ListBucket", # HeadBucket: whether the bucket exists, and its region
      "s3:GetBucketAcl",
      "s3:GetBucketCORS",
      "s3:GetBucketWebsite",
      "s3:GetBucketVersioning",
      "s3:GetAccelerateConfiguration",
      "s3:GetBucketRequestPayment",
      "s3:GetBucketLogging",
      "s3:GetLifecycleConfiguration",
      "s3:GetReplicationConfiguration",
      "s3:GetBucketObjectLockConfiguration",
      "s3:GetBucketTagging",
      "s3:GetBucketPolicy",            # also aws_s3_bucket_policy
      "s3:GetEncryptionConfiguration", # also aws_s3_bucket_server_side_encryption_configuration
      "s3:GetBucketOwnershipControls", # aws_s3_bucket_ownership_controls
      "s3:GetBucketPublicAccessBlock", # aws_s3_bucket_public_access_block
    ]
    resources = [aws_s3_bucket.frontend.arn]
  }

  statement {
    sid = "RefreshCloudFrontDistribution"
    actions = [
      "cloudfront:GetDistribution",
      "cloudfront:ListTagsForResource",
    ]
    resources = [aws_cloudfront_distribution.frontend.arn]
  }

  statement {
    sid       = "RefreshOriginAccessControl"
    actions   = ["cloudfront:GetOriginAccessControl"]
    resources = [aws_cloudfront_origin_access_control.frontend.arn]
  }

  # frontend.tf looks two managed policies up by name, which means listing them
  # all. AWS requires Resource "*" for these List calls: they have no resource
  # to scope to. They return policy names and IDs, which are the same in every
  # account.
  statement {
    sid = "FindManagedCloudFrontPolicies"
    actions = [
      "cloudfront:ListCachePolicies",
      "cloudfront:ListResponseHeadersPolicies",
    ]
    resources = ["*"]
  }

  # Managed policies belong to AWS rather than this account, so the account
  # field is left open; the policy ID, a UUID, is what pins each one.
  statement {
    sid     = "ReadManagedCachePolicy"
    actions = ["cloudfront:GetCachePolicy"]
    resources = [
      "arn:${local.partition}:cloudfront::*:cache-policy/${data.aws_cloudfront_cache_policy.caching_optimized.id}",
    ]
  }

  statement {
    sid     = "ReadManagedResponseHeadersPolicy"
    actions = ["cloudfront:GetResponseHeadersPolicy"]
    resources = [
      "arn:${local.partition}:cloudfront::*:response-headers-policy/${data.aws_cloudfront_response_headers_policy.security_headers.id}",
    ]
  }

  # --- github_oidc.tf, this file, lambda.tf: IAM ------------------------------

  # aws_iam_role reads the role (tags included), lists and reads its inline
  # policies, and lists attached managed policies. GetRolePolicy is also what
  # aws_iam_role_policy reads.
  statement {
    sid = "RefreshIamRoles"
    actions = [
      "iam:GetRole",
      "iam:ListRolePolicies",
      "iam:GetRolePolicy",
      "iam:ListAttachedRolePolicies",
    ]
    resources = [
      aws_iam_role.github_actions_deploy.arn,
      aws_iam_role.github_actions_plan.arn,
      aws_iam_role.lambda_exec.arn,
    ]
  }

  statement {
    sid       = "RefreshGitHubOidcProvider"
    actions   = ["iam:GetOpenIDConnectProvider"]
    resources = [local.github_oidc_provider_arn]
  }

  # Only when the provider is shared and looked up by URL rather than managed
  # here (create_github_oidc_provider = false). IAM has no resource to scope
  # this List call to, so AWS requires Resource "*". It returns provider ARNs.
  dynamic "statement" {
    for_each = var.create_github_oidc_provider ? [] : [true]

    content {
      sid       = "FindSharedGitHubOidcProvider"
      actions   = ["iam:ListOpenIDConnectProviders"]
      resources = ["*"]
    }
  }

  # --- budget.tf ---------------------------------------------------------------

  # ViewBudget covers DescribeBudget, DescribeNotificationsForBudget and
  # DescribeSubscribersForNotification, which is how the provider reads the
  # budget and its recipients. It is also what the import in budget.tf needs.
  statement {
    sid = "RefreshBudget"
    actions = [
      "budgets:ViewBudget",
      "budgets:ListTagsForResource",
    ]
    resources = [aws_budgets_budget.monthly_cost.arn]
  }

  # sts:GetCallerIdentity (data.aws_caller_identity, and the provider's own
  # credential check) needs no permission and cannot be denied.
}

resource "aws_iam_role_policy" "github_actions_plan" {
  name   = "plan-read-only"
  role   = aws_iam_role.github_actions_plan.id
  policy = data.aws_iam_policy_document.github_actions_plan.json
}
