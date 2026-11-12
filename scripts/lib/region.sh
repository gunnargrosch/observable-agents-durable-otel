# Sourced by the scripts that print console links or call the AWS CLI.
# Sets and exports AWS_REGION from AWS_REGION, AWS_DEFAULT_REGION or the region
# of the active AWS CLI profile, and stops with a message if there is none.

AWS_REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-}}"
if [[ -z "$AWS_REGION" ]]; then
  AWS_REGION="$(aws configure get region 2>/dev/null || true)"
fi
if [[ -z "$AWS_REGION" ]]; then
  echo "No AWS region found. Set AWS_REGION, or configure one for your profile: aws configure set region <region>" >&2
  exit 1
fi
export AWS_REGION
