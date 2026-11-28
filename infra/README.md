# Infra — Mosaico ao Vivo

Este Terraform cria o ambiente da demo em um projeto GCP:

| Recurso                      | Nome                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| Bucket privado dos desenhos  | `<project_id>-mosaico-fing`, com prefixos `desenhos/` e `mosaicos/` e ciclo de vida de `retention_days` |
| Artifact Registry (Docker)   | `mosaico`                                                                                               |
| Cloud Run                    | `mosaico-draw` (app + API) e `mosaico-mcp` (servidor MCP)                                               |
| Contas de serviço            | `mosaico-draw`, `mosaico-mcp` e `mosaico-deployer`                                                      |
| Secret Manager               | `mosaico-mcp-path-secret`, o segredo do path do conector                                                |
| Workload Identity Federation | pool `mosaico-github`, provider `github-oidc`                                                           |

Os serviços Cloud Run nascem com uma imagem placeholder. A imagem real é publicada pelo workflow `deploy.yml`, e o Terraform ignora mudanças nela.

## Pré-requisitos

- Terraform 1.6 ou mais recente.
- `gcloud` autenticado com uma conta que tenha Owner (ou permissões equivalentes) no projeto.
- Application Default Credentials: `gcloud auth application-default login`.

## 1. Bucket do state (uma vez por projeto)

```bash
PROJECT_ID=meu-projeto-gcp
gcloud storage buckets create "gs://${PROJECT_ID}-tfstate" \
  --project "$PROJECT_ID" \
  --location southamerica-east1 \
  --uniform-bucket-level-access \
  --public-access-prevention
gcloud storage buckets update "gs://${PROJECT_ID}-tfstate" --versioning
```

## 2. Init e apply

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars   # ajuste o project_id
terraform init -backend-config="bucket=${PROJECT_ID}-tfstate"
terraform plan
terraform apply
```

A API do Cloud Resource Manager precisa estar ativa antes do primeiro `apply`. Se ele falhar por isso, rode `gcloud services enable cloudresourcemanager.googleapis.com --project "$PROJECT_ID"` e repita.

### Ilustração pelo Claude (opcional, recomendado)

O `apply` cria o secret `mosaico-anthropic-api-key` vazio. Grave a chave fora do state e ligue a ilustração:

```bash
printf '%s' "$ANTHROPIC_API_KEY" | gcloud secrets versions add mosaico-anthropic-api-key --data-file=- --project "$PROJECT_ID"
terraform apply -var illustration_enabled=true
```

Com `illustration_enabled=true`, o `mosaico-draw` recebe a chave e passa a ter CPU sempre alocada (`cpu_idle = false`), porque as ilustrações rodam depois da resposta do upload. Isso cobra a instância enquanto ela está de pé: use junto com `min_instances` só perto do evento.

## Alternativa: deploy sem contas de serviço próprias

Quando a conta não pode criar contas de serviço, roles, secrets nem o pool do WIF (caso do `sauter-poc-genai` em 28/11/2026), use `scripts/deploy-sem-sa.sh`. Ele precisa só de `run.admin`, `cloudbuild.builds.editor`, `artifactregistry.admin`, `storage.admin` e `iam.serviceAccountUser`.

- Os dois serviços rodam com a conta padrão do Compute (`<número>-compute@…`).
- As imagens saem do Cloud Build (`infra/cloudbuild.yaml`), com a tag do commit.
- O MCP assina e serve os próprios links de arquivo (`URL_SIGNING=self`, `GET /files/<chave>?exp&sig`), porque a conta padrão não assina URLs do GCS.
- O segredo do conector (e a chave da API, com `CLAUDE=on`) vão como **variáveis de ambiente**: quem tem leitura no projeto consegue ver. Troque os dois depois do evento. Redeploys reaproveitam o segredo do conector.
- O bucket `<projeto>-mosaico-fing`, o Artifact Registry `mosaico` e o bucket de state continuam no Terraform (apply parcial).
- `/healthz` responde 404 de fora: o Cloud Run reserva caminhos terminados em "z". O probe interno funciona.

```bash
scripts/deploy-sem-sa.sh                         # build + deploy
MIN_INSTANCES=1 scripts/deploy-sem-sa.sh         # dia do evento
ANTHROPIC_API_KEY=… CLAUDE=on scripts/deploy-sem-sa.sh   # liga ilustração e cena
```

## 3. Variáveis do GitHub

O `deploy.yml` lê quatro variáveis do repositório. Ele não usa secrets, porque a autenticação vem do OIDC do próprio GitHub.

| Variável           | Valor                                        |
| ------------------ | -------------------------------------------- |
| `GCP_PROJECT_ID`   | o `project_id`                               |
| `GCP_REGION`       | a `region`, por exemplo `southamerica-east1` |
| `GCP_WIF_PROVIDER` | `terraform output -raw wif_provider`         |
| `GCP_DEPLOY_SA`    | `terraform output -raw deployer_sa_email`    |

Com a CLI do GitHub:

```bash
gh variable set GCP_PROJECT_ID --body "$PROJECT_ID"
gh variable set GCP_REGION --body "southamerica-east1"
gh variable set GCP_WIF_PROVIDER --body "$(terraform output -raw wif_provider)"
gh variable set GCP_DEPLOY_SA --body "$(terraform output -raw deployer_sa_email)"
```

Depois disso, um push na `main` (ou um disparo manual do workflow **Deploy**) publica as imagens e atualiza os serviços.

## 4. URL do conector MCP

```bash
terraform output -raw mcp_connector_url
```

Essa URL (`https://mosaico-mcp-...run.app/mcp/<segredo>`) é cadastrada no claude.ai como conector customizado, sem autenticação. Em planos Team ou Enterprise, quem cadastra é o Owner da organização. Trate a URL como uma credencial: quem a tiver consegue listar os desenhos e marcar exclusões.

O app de desenho, destino do QR Code, fica em:

```bash
terraform output -raw draw_url
```

## Dia do evento

Deixe uma instância sempre quente nos dois serviços para evitar cold start:

```bash
terraform apply -var min_instances=1
```

## Pós-evento

1. Volte para zero instâncias:
   ```bash
   terraform apply -var min_instances=0
   ```
2. Troque o segredo do conector. O serviço referencia uma versão fixa do secret, então o próprio apply sobe uma revisão nova, e a URL antiga deixa de funcionar:
   ```bash
   terraform apply -replace=random_password.mcp_path_secret
   ```
3. Os desenhos somem sozinhos após `retention_days` pela regra de ciclo de vida. Para apagar tudo na hora:
   ```bash
   gcloud storage rm "gs://$(terraform output -raw bucket_name)/**"
   ```
4. Para desmontar o ambiente inteiro:
   ```bash
   terraform destroy
   ```
   O bucket tem `force_destroy = true`, então é apagado mesmo com objetos dentro. O bucket do state não é gerenciado aqui e continua existindo.
