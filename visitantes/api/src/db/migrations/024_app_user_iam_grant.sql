-- migrate:dsql-only
-- Liga o papel app_user à role da Lambda (terraform output -raw lambda_role_arn em visitantes/infra).
-- A role só tem dsql:DbConnect, então a Lambda nunca entra como admin.
-- Se a role mudar de ARN, criar uma migration nova com AWS IAM REVOKE e outro AWS IAM GRANT.
AWS IAM GRANT app_user TO 'arn:aws:iam::697697503238:role/visitantes-api-role';
