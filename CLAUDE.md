# CLAUDE.md — RSCT Framework

> Operational notes for contributors and AI agents working **on** this
> repository. For end-user / installer documentation, see
> **[README.md](README.md)**.

---

## Sobre este projeto

Este projeto é a implementação operacional do **RSCT Workflow Framework**,
conforme descrito no artigo de referência:
<https://medium.com/@raphael.fnds/rsct-workflow-framework-turning-ai-into-a-real-engineering-copilot-2f4a44bd7117>.

A proposta é manipular a **memória de projeto do Claude Code** em
conjunto com **preferências do usuário** para conduzir o agente de IA
por roteiros com padrões rígidos — reduzindo retrabalho e maximizando
produtividade em engenharia de software assistida por IA.

A implementação inclui um servidor MCP companion (`rsct-mcp`) cuja
função é **bloquear mecanicamente** as brechas comportamentais que a
IA possa explorar para burlar os padrões estabelecidos ou estender
indevidamente autorizações concedidas para tarefas anteriores
(comportamentos como "já tive OK para commit há 5 minutos, vou commitar
de novo agora", ou "vou pular o plano porque é só um ajuste pequeno").

## Portabilidade cross-OS (Windows / Linux / macOS / WSL)

**Toda alteração no projeto — prompts bash, scripts, código do
`rsct-mcp`, templates — deve funcionar sem regressão nos três
sistemas operacionais alvo: Windows (Git Bash / MSYS2), Linux
(qualquer distro com GNU coreutils) e macOS (BSD coreutils, sem
GNU pré-instalado). O WSL é o quarto ambiente — ver a subseção
"WSL" abaixo.**

Não é aceitável "funciona no meu Windows" como prova de pronto. As
diferenças que historicamente quebraram o projeto:

| Categoria | Windows (Git Bash) | Linux (GNU) | macOS (BSD) |
|---|---|---|---|
| `grep` alternation | `\|` (BRE GNU ext) | `\|` (BRE GNU ext) | **falha silenciosa** — usar `-E "(a\|b)"` |
| `grep -iF` (case-insens + fixed) | **SIGABRT / core dump** (grep 3.0) — usar `tr`+`case` | OK | OK |
| `sed -i` flag | sem sufixo | sem sufixo | exige `sed -i '' ...` ou Perl |
| CRLF line endings | git autocrlf adiciona `\r` | LF nativo | LF nativo |
| `awk`/`sed` **vendo** o `\r` | **cegos** — MSYS abre em modo texto e descarta o CR antes de `$0` existir | enxergam o `\r` | enxergam o `\r` |
| `\b` em `node -e '...'` | MSYS colapsa `\\b` → `\b` (backspace) | shell preserva | shell preserva |
| Tools default | `sha256sum`, `awk` GNU | `sha256sum`, `awk` GNU | `shasum -a 256`, BSD awk |

Pelo menos um dos sistemas é a primeira vez que cada bug
aparece — Windows quase sempre é onde o dev roda primeiro, mas a
falha silenciosa em macOS BSD `grep` (anti-pattern #2 abaixo) é a
classe de bug mais perigosa porque não há mensagem de erro: o
comando "funciona" mas devolve resultado vazio.

**Como aplicar na prática:**

1. **Prefira POSIX puro** sobre extensões GNU. ERE (`-E`) > BRE em
   `grep`/`sed`/`awk`. Char classes (`[|]`) ao invés de escapes (`\|`).
2. **Para SHA / regex `$`-anchored**, sempre `tr -d '\r'` antes do
   pipe (CRLF tolerance — anti-pattern #4 abaixo).
3. **Para `sha256` portable**, usar o helper `sha256_compute()` que
   detecta `sha256sum` / `shasum` / `openssl dgst` (já presente em
   `prompts/01-setup.md` e `prompts/03-uninstall.md`).
4. **Para `\b` em `node -e`**, sempre `String.fromCharCode(92)` para
   construir backslashes em vez de literal `"\\"` (MED-16 / CAP-20).
5. **Antes do ship**, mentalmente (ou via smoke test em sandbox)
   verifique cada um dos três OS e as combinações de WSL —
   especialmente os patterns que acabaram de mudar.

Histórico de quebras cross-OS que motivaram esta regra:
CAP-10/16 (CRLF), CAP-17 (sed delimiter BSD), CAP-18 (BRE `\|`),
CAP-20 (escape level em `node -e`), CAP-21 (BRE `\|` Phase 1.8).

### WSL (Windows Subsystem for Linux)

Há três combinações, e toda medição deve dizer qual delas foi feita:

1. tudo dentro do WSL (clone e scripts no disco do Linux);
2. dentro do WSL com o clone no disco do Windows (`/mnt/c/...`);
3. no Windows (Git Bash) com o clone dentro do WSL (`//wsl.localhost/...`).

**Sem `--wsl`, o instalador só alcança a 3.** `scripts/install.sh` e
`scripts/uninstall-framework.sh` se recusam a rodar dentro do WSL — trava
proposital, porque o Claude Code do Windows não lê `/home/<user>/.rsct/`.
Com `--wsl` (desde a 2.19.0, #110, ADR-032), eles instalam para um Claude
Code que roda dentro do WSL, nas combinações 1 e 2: o PATH perde as pastas
do lado Windows e o script para antes de escrever se algum destino estiver
do lado Windows. Medir um trecho dentro do WSL não prova que o produto
funciona lá: rode o script inteiro antes de afirmar.

Diferenças medidas (#74, 2026-10-04):

| Fato medido | O que fazer |
|---|---|
| O npm do Windows não instala a partir de pasta de rede: com o diretório atual em `//wsl.localhost/...`, `npm install -g .` cria um link para `C:\wsl.localhost\...` (inexistente) e sai com código 0 | copiar para o disco local antes de instalar |
| Dentro do WSL o PATH do Windows vem junto: `command -v rsct-mcp`, `claude` e `npm` respondem com os atalhos do Windows em `/mnt/c/...`, mesmo sem nada instalado no Linux | provar por identidade de arquivo (`[ a -ef b ]`) antes de confiar ou executar; nunca só pelo nome |
| O WSL enxerga o `\r` de um arquivo do disco do Windows: `awk '{ print length($0) }'` sobre `abc\r\n` dá 4 no WSL e 3 no Git Bash | vale o anti-pattern #4 (normalizar com `tr -d '\r'`) |

## Acréscimo ao ciclo original — fase V (Verification)

O ciclo original do artigo é **R → S → C → T**
(Research → Specification → Code → Test).

Esta implementação introduz uma fase intermediária **V (Verification)**
entre Specification e Code:

```
R → S → V → C → T
```

Após a aprovação da especificação pelo desenvolvedor, a V é uma varredura
em nível de auditoria contra a especificação aprovada — buscando brechas,
possíveis bugs, detalhes que passaram batido, redundâncias, inconsistências
ou gaps.

Nos tiers `standard` e `complex` a V é **obrigatória**: `rsct_phase_code_start`
recusa o início do código sem uma V concluída para o mesmo `spec_ref`, a menos
que receba `override_verification_skip=true` junto com um `dev_approval` — o
que força a janela do sistema operacional e fica no log de auditoria. Nos tiers
`trivial` e `small` a V é opcional, e a IA deve **perguntar explicitamente** se
o desenvolvedor deseja a varredura.

Se a varredura encontrar itens relevantes, a especificação (ou plano) deve ser
**ajustada** antes do início da fase Code. A fase V é parte da camada mecânica
via `rsct_phase_verification_start` / `_complete` no `rsct-mcp`. Com o auditor
do projeto ligado, nos tiers `standard` e `complex` cobertos por `auditor.tiers`,
a V só fecha com o registro do papel `pm` sobre o plano.

## Acréscimo ao ciclo — fase REVIEW (code review)

Após a fase Test, esta implementação introduz uma fase **REVIEW** (revisão
do código e dos testes produzidos), que fecha o ciclo:

```
R → S → V → C → T → REVIEW
```

A distinção em relação à fase V: a **V audita a especificação/plano**
(antes de escrever código); a **REVIEW audita o código e os testes já
escritos, com a suíte verde** — buscando bugs de correção, brechas de
segurança, regressões e quebras cross-OS no que foi efetivamente implementado.

Desde a 2.11.0 (#62) a REVIEW é **obrigatória em todo tier**, sem pergunta e
sem exceção: `include_review` e `override_review_skip` foram removidos. A
âncora é mecânica — `rsct_request_commit` recusa código que nenhuma REVIEW
concluída cobre. Na REVIEW, `rsct_phase_review_complete` faz a limpeza
mecânica: todo comentário dos arquivos tocados sai, e o fato medido que morava
num comentário migra para o arquivo de decisões. Uma correção feita durante a
REVIEW que mude comportamento pede T de novo e depois REVIEW de novo. Não
confundir a fase REVIEW com `rsct_persona_review` (uma lente consultiva,
sem estado).

## Regra de edição deste arquivo

Este `CLAUDE.md` é mantido por **desenvolvedores e contribuidores** do
projeto e recebe entradas progressivas sobre o que funciona, o que não
funciona, decisões de design, armadilhas conhecidas e contexto
acumulado.

**A IA não pode adicionar, modificar ou remover qualquer conteúdo
deste arquivo sem solicitação ou aprovação explícita** de um
desenvolvedor ou contribuidor identificado. A IA pode propor sugestões
de edição em chat para revisão, mas a escrita só deve ocorrer após
autorização explícita por ação — autorizações genéricas ("você pode
mexer no CLAUDE.md") não cobrem mudanças futuras; cada edição requer
um OK específico.

## Leitura recomendada

Para detalhes operacionais completos do framework — instalação,
comandos slash (`/rsct-setup`, `/rsct-universe`,
`/rsct-uninstall`, `/rsct-clean-code`),
estrutura do repositório,
catálogo das ferramentas do `rsct-mcp`, fluxo de uso e estado de
versão — consulte o **[README.md](README.md)** na raiz do projeto.

Para **como conduzir uma sessão de trabalho neste repositório** — protocolo
de bootstrap, classificação de tier, o ciclo R → S → V → C → T → Rv,
semântica de autorização e disciplina de plan-tracking — consulte o
**[AGENTS.md](AGENTS.md)**. Ele é o contrato que substitui os gates
mecânicos, já que o framework não está instalado no próprio repositório.

---

## Padrões a evitar nos prompts bash (anti-regressões)

Erros recorrentes em ciclos de fix anteriores são listados aqui para
não voltar a ocorrer. Qualquer agente / contribuidor escrevendo bash
nos prompts (`prompts/*.md`) deve revisar esta seção antes de propor
mudanças que envolvem loops, regex, ou substituição de placeholders.

### 1. `| while` com contadores ou variáveis externas — PROIBIDO

```bash
# ❌ NÃO usar — variáveis modificadas dentro do loop são perdidas
cmd | while read x; do COUNT=$((COUNT + 1)); done
echo "$COUNT"   # imprime 0 mesmo se o loop processou N linhas

# ✅ Forma correta — process substitution mantém o while no shell pai
while read x; do COUNT=$((COUNT + 1)); done < <(cmd)
echo "$COUNT"   # imprime N
```

Razão: `| while` executa o lado direito do pipe em um **subshell**;
qualquer variável modificada dentro morre quando o subshell termina.
Histórico:
- CAP-13 (v0.6.7) caiu nisso na Phase 4.6 additive-merge.
- CAP-19 (v0.7.4) reintroduziu na Phase 4.5/4.5b/4.6 OUT_OF_SCOPE
  scan e foi pego em auditoria antes do ship.

### 2. Alternation `\|` em BRE — usar ERE `-E`

```bash
# ❌ GNU BRE extension — falha silenciosa em BSD grep (macOS)
grep -q '\[\(APP_NAME\|ORG_SLUG\)\]' file

# ✅ POSIX ERE — portable
grep -qE '\[(APP_NAME|ORG_SLUG)\]' file
```

Histórico: CAP-18 AUDIT-C (v0.7.3).

**EXCEÇÃO — nunca aplique este reflexo ao `§`.** O `§` é U+00A7, que em UTF-8
ocupa **dois bytes** (`c2 a7`). Dentro de bracket expression, `[§]` é lido como
"um byte, `c2` OU `a7`" e **não casa NADA** — sem erro, sem aviso, resultado
vazio. Medido em grep 3.0 (Git Bash), sed 4.9 e gawk 5.0.

```bash
# ❌ NÃO casa nada, em silêncio — a excisão de seção "roda" e não remove nada
grep -c "<!-- RSCT-[§]C-BEGIN" CLAUDE.md      # → 0, sempre

# ✅ Byte-literal: -F (NUNCA com -i, anti-pattern #7) ou awk index()
grep -cF "<!-- RSCT-§C-BEGIN" CLAUDE.md
awk -v b="<!-- RSCT-§C-BEGIN" 'index($0,b)==1 { ... }' CLAUDE.md
```

Em `node -e`, construa o caractere com `String.fromCharCode(167)` para manter o
`-e` em ASCII puro (mesma razão do anti-pattern #5 — o MSYS mangla escapes).

Regra prática: o `§` entra **cru**, nunca entre colchetes, nunca quantificado.
Todo match sobre marcadores `RSCT-§X` no repo é byte-literal por isso.

Histórico: #45 (v2.7.0) — o classificador de seções do `01-setup.md` Phase 4.3b
e a excisão do `03-uninstall.md` dependem disso; um `[§]` ali desliga a remoção
de seções sem nenhum sinal.

### 3. `|` como delimiter de sed quando o pattern contém `|` literal

```bash
# ❌ Pattern com `\|` é interpretado como ERE alternation
sed -E 's|<!-- foo \| updated: ...|<!-- foo | updated: NEW|' file
# Match adjacente (qualquer linha com " | updated:") foi mutada!

# ✅ Trocar para `#` delimiter + char class `[|]`
sed -E "s#<!-- foo [|] updated: [0-9-]+( -->)#<!-- foo | updated: NEW\\1#" file
```

Histórico: CAP-17 (v0.7.3) — bug pego na Phase 4.2 Step D do prompt
`01-setup.md` em run real no acme-api.

### 4. CRLF — sempre normalizar antes de regex `$`-anchored ou SHA

```bash
# ❌ Em Windows com autocrlf, $ não casa (resíduo \r)
awk '/^foo$/{ ... }' file

# ✅ Strip CRLF antes
tr -d '\r' < file | awk '/^foo$/{ ... }'
```

**E nunca tente o contrário: `awk`/`sed` não conseguem detectar nem preservar
CRLF no Git Bash.** O MSYS abre o arquivo em modo texto e o CR é descartado
**antes** de o script enxergar a linha — não é "ignorado", ele não existe para
o script. Medido em Git Bash, arquivo com bytes `61 62 63 0d 0a` verificados:

```bash
awk '{ print length($0) }' crlf.txt     # → 3, não 4 (o CR sumiu)
awk '/\r$/ { c++ }'                     # → 0 linhas casam
sed -n 's/\r$/X/p' crlf.txt             # → nada
awk '{ print }' crlf.txt > out.txt      # → out.txt sai LF: 61 62 63 0a
```

Ou seja, `awk` **normaliza sozinho na saída**, em silêncio. Um script escrito
para detectar ou preservar CRLF funciona no Linux/macOS (onde `awk` lê binário
e enxerga o CR) e **não faz nada no Windows** — mesmo script, dois
comportamentos, zero mensagem de erro. É a classe de falha silenciosa que esta
seção existe para prevenir, na direção inversa do anti-pattern acima.

Regra: normalizar explicitamente com `tr -d '\r'` e trabalhar em LF. Se um
artefato precisa sair em CRLF, isso é decisão de escrita (quem gera o arquivo),
nunca algo a ser preservado através de um pipe `awk`/`sed`.

Histórico: CAP-10 (SHA pipelines), CAP-16 v0.7.2 (Phase 4.4b backfill);
a cegueira `awk`/`sed` foi medida em 2026-08-22 durante a #73, ao tentar
preservar CRLF no backfill do `.gitignore` — tentativa revertida.

### 5. JSON.parse → JSON.stringify em arquivos managed — PROIBIDO

`JSON.parse` + `JSON.stringify(json, null, 2)` reformata o arquivo
inteiro (whitespace, key order). Histórico CAP-9 → CAP-15:
acme-app install reformatou `.rsct.json` colateralmente,
introduzindo diff cosmético que escondeu mudanças reais.

Exceção documentada: `.claude/settings.json` install/scrub
(`01-setup.md` Phase 4.V.c e `03-uninstall.md` Phase 4.V.a) **e
`.mcp.json` project-scope** (`01-setup.md` Phase 4.V.c2 e
`03-uninstall.md` Phase 4.V.a2 — CAP-48/49/50) onde o merge
estruturado é obrigatório porque a entrada aninha em
`mcpServers.<nome>` — esses blocos carregam o comentário
`EXCEPTION: structured merge required`. No `.mcp.json` a própria chave
do servidor (`"rsct"` sob `"mcpServers"`) é o marcador; o uninstall
limpa por chave, nunca por padrão de nome.

Para `.rsct.json`: sempre `sed -i in-place` ou Node text-splice
(sem JSON.parse global). Histórico: CAP-15 P0 #1 e P0 #4.

### 6. Variáveis fantasma — sempre definir antes do uso

Antes de referenciar uma variável dentro de um bloco bash, garantir
que ela é populada pela Phase anterior ou fornecer fallback seguro
(`${VAR:-default}`). Variável não-definida vira string vazia silenciosa
e quebra loops/comparações sem mensagem de erro útil.

Histórico: CAP-18 AUDIT-A (v0.7.3) — primeira versão do loop
introduzia `SECTIONS_TO_REMOVE` sem fallback; loop rodaria vazio
em silêncio e o uninstall ficaria broken sem aviso.

### 7. `grep -iF` (case-insensitive + fixed-string) — CRASHA no Git Bash

A combinação das flags `-i` **e** `-F` no **GNU grep 3.0** que
acompanha o Git Bash (MSYS2/MinGW) provoca **SIGABRT / core dump**
(`Aborted — core dumped`, rc=134) — de forma **determinística, com
qualquer entrada** — e ainda deixa um `grep.exe.stackdump` no
diretório.

```bash
# ❌ CRASHA no Git Bash (grep 3.0) — qualquer ordem: -iF, -Fi, -qiF
ls "$DIR" | grep -iF "$NEEDLE"

# ✅ POSIX puro, case-insensitive, sem grep — tr (case-fold) + case glob
NEEDLE_LC=$(printf '%s' "$NEEDLE" | tr 'A-Z' 'a-z')
for c in "$DIR"/*/; do
  [ -d "$c" ] || continue
  c_lc=$(printf '%s' "$(basename "$c")" | tr 'A-Z' 'a-z')
  case "$c_lc" in *"$NEEDLE_LC"*) echo "$c" ;; esac
done
```

Só a **combinação** `-i`+`-F` quebra; `-iE`, `-qiE`, `-qF`, `-qxF`
e `-F`/`-i` isolados funcionam normalmente. Quando precisar de
case-insensitive + fixed-string, normalize o case com `tr` e use
`-F` (sem `-i`), ou `tr` + `case` glob (zero dependência de grep).

Histórico: CAP-41 (v0.7.13) — a linha `ls | grep -iF "$BASENAME"`
da Phase 1.7 crashava em **todo** run Windows, silenciosamente (era
o tail de um bloco diagnostic-only, então o core-dump passava
despercebido). Pego ao validar o fix de UNC `PROJECT_ENCODED` (B2 do
field-report WSL2-from-Windows). Trocada por `tr`+`case`.

### Regra-mãe

**Toda mudança em bash dentro de prompts/*.md** deve incluir:
1. Smoke test que exercita contadores / variáveis externas após o
   bloco.
2. Verificação cross-OS quando aplicável (GNU vs BSD: sed, grep,
   awk).
3. Sanity check pós-mutação (`if grep -q ... ; then echo OK; else
   echo ERROR >&2; exit 1; fi`).

Se a mudança não cabe em smoke test, ela provavelmente está
violando algum dos padrões acima.
