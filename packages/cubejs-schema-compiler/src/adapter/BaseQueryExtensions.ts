/* eslint-disable no-unused-vars,prefer-template */

/**
 * @fileoverview Fork extensions of BaseQuery: correlated sub-queries, `dynamicSql`,
 * the `CONTEXT` query-members proxy, `isUsed()` / `usedFilters()` / `usedGranularity()`
 * member helpers and the SQL logical expression tree utilities.
 *
 * The code lives here, not in BaseQuery.ts, so that upstream changes to BaseQuery do not
 * conflict with it. BaseQuery.ts calls `installBaseQueryExtensions(BaseQuery)` once and
 * declares the installed members in `interface BaseQuery`.
 */

import R from 'ramda';

import { UserError } from '../compiler/UserError';

// Set by installBaseQueryExtensions(); the methods below refer to the class by this name.
let BaseQuery: any;

const SQL_WORD_CHAR = /[A-Za-z0-9_$]/;
const SQL_TEMPLATE_PLACEHOLDER = /\$\{\s*([A-Za-z_][A-Za-z0-9_$]*)\.[^{}]*\}/g;
const SQL_TEMPLATE_REFERENCE = /\$\{\s*([^{}]+?)\s*\}/g;

const isSqlWordBoundary = (char: any) => !char || !SQL_WORD_CHAR.test(char);

function extractCubeParamsFromSql(sqlExpression: any): any {
  if (!sqlExpression || typeof sqlExpression !== 'string') {
    return [];
  }

  const foundCubeParams = [];
  let match = SQL_TEMPLATE_PLACEHOLDER.exec(sqlExpression);

  while (match) {
    const cubeName = match[1];
    if (cubeName && foundCubeParams.indexOf(cubeName) === -1) {
      foundCubeParams.push(cubeName);
    }
    match = SQL_TEMPLATE_PLACEHOLDER.exec(sqlExpression);
  }

  SQL_TEMPLATE_PLACEHOLDER.lastIndex = 0;
  return foundCubeParams;
}

function extractSqlTemplateReferences(sqlExpression: any): any {
  if (!sqlExpression || typeof sqlExpression !== 'string') {
    return [];
  }

  const references = [];
  let match = SQL_TEMPLATE_REFERENCE.exec(sqlExpression);

  while (match) {
    const reference = (match[1] || '').trim();
    if (reference && references.indexOf(reference) === -1) {
      references.push(reference);
    }
    match = SQL_TEMPLATE_REFERENCE.exec(sqlExpression);
  }

  SQL_TEMPLATE_REFERENCE.lastIndex = 0;
  return references;
}

function replaceSqlTemplateReferences(sqlExpression: any, replaceReference: any): any {
  if (!sqlExpression || typeof sqlExpression !== 'string') {
    return sqlExpression;
  }

  if (typeof replaceReference !== 'function') {
    return sqlExpression;
  }

  SQL_TEMPLATE_REFERENCE.lastIndex = 0;
  return sqlExpression.replace(SQL_TEMPLATE_REFERENCE, (_, reference) => {
    const normalizedReference = (reference || '').trim();
    const replacement = replaceReference(normalizedReference);
    return `\${${replacement || normalizedReference}}`;
  });
}

function serializeSqlLogicalExpressionNode(node: any): any {
  if (!node || typeof node !== 'object') {
    return '';
  }

  if (isSqlLogicalGroupNode(node)) {
    const values = node.values
      .map((childNode) => serializeSqlLogicalExpressionNode(childNode))
      .filter(Boolean);

    if (!values.length) {
      return '';
    }

    if (values.length === 1) {
      return values[0];
    }

    return `(${values.join(` ${node.operator.toUpperCase()} `)})`;
  }

  const definition = typeof node.definition === 'string'
    ? node.definition.trim()
    : (typeof node.sql === 'string' ? node.sql.trim() : '');

  if (!definition) {
    return '';
  }

  return `(${stripOuterParentheses(definition)})`;
}

function toSqlFunctionExpression(definition: any, cubeParams: any = []): any {
  const normalizedCubeParams = R.uniq(
    (Array.isArray(cubeParams) ? cubeParams : [])
      .filter((cubeParam) => typeof cubeParam === 'string')
      .map((cubeParam) => cubeParam.trim())
      .filter(Boolean)
  );

  return [
    ...normalizedCubeParams,
    `return \`${definition}\``
  ];
}

function walkSqlWithQuoteAndDepth(expression: any, onTopLevelToken: any): any {
  let depth = 0;
  let inSingleQuote = false;
  let templatePlaceholderDepth = 0;
  let hasNegativeDepth = false;

  for (let i = 0; i < expression.length; i++) {
    const char = expression[i];
    const nextChar = expression[i + 1];

    if (templatePlaceholderDepth > 0) {
      if (char === '{') {
        templatePlaceholderDepth += 1;
      } else if (char === '}') {
        templatePlaceholderDepth -= 1;
      }
      continue;
    }

    if (inSingleQuote) {
      if (char === '\'' && nextChar === '\'') {
        i += 1;
        continue;
      }
      if (char === '\'') {
        inSingleQuote = false;
      }
      continue;
    }

    // Cube expressions are JS template strings with SQL placeholders like ${cube.member}.
    // Treat placeholders as atomic chunks and ignore AND/OR inside them.
    if (char === '$' && nextChar === '{') {
      templatePlaceholderDepth = 1;
      i += 1;
      continue;
    }

    if (char === '\'') {
      inSingleQuote = true;
      continue;
    }

    if (char === '(') {
      depth += 1;
      continue;
    }

    if (char === ')') {
      depth -= 1;
      if (depth < 0) {
        hasNegativeDepth = true;
      }
      continue;
    }

    if (depth === 0 && onTopLevelToken) {
      onTopLevelToken(i);
    }
  }

  return {
    depth,
    hasNegativeDepth,
    hasUnclosedQuote: inSingleQuote,
    hasUnclosedTemplatePlaceholder: templatePlaceholderDepth !== 0
  };
}

function canTrimOutermostParentheses(expression: any): any {
  if (!expression.startsWith('(') || !expression.endsWith(')')) {
    return false;
  }

  let depth = 0;
  let inSingleQuote = false;
  let templatePlaceholderDepth = 0;

  for (let i = 0; i < expression.length; i++) {
    const char = expression[i];
    const nextChar = expression[i + 1];

    if (templatePlaceholderDepth > 0) {
      if (char === '{') {
        templatePlaceholderDepth += 1;
      } else if (char === '}') {
        templatePlaceholderDepth -= 1;
      }
      continue;
    }

    if (inSingleQuote) {
      if (char === '\'' && nextChar === '\'') {
        i += 1;
        continue;
      }
      if (char === '\'') {
        inSingleQuote = false;
      }
      continue;
    }

    if (char === '$' && nextChar === '{') {
      templatePlaceholderDepth = 1;
      i += 1;
      continue;
    }

    if (char === '\'') {
      inSingleQuote = true;
      continue;
    }

    if (char === '(') {
      depth += 1;
      continue;
    }

    if (char === ')') {
      depth -= 1;
      if (depth < 0) {
        return false;
      }
      if (depth === 0 && i < expression.length - 1) {
        return false;
      }
    }
  }

  return !inSingleQuote && !templatePlaceholderDepth && depth === 0;
}

function stripOuterParentheses(expression: any): any {
  let normalized = expression.trim();
  while (canTrimOutermostParentheses(normalized)) {
    normalized = normalized.slice(1, -1).trim();
  }
  return normalized;
}

function splitByTopLevelLogicalOperator(expression: any, operator: any): any {
  const upperOperator = operator.toUpperCase();
  const parts = [];
  let partStart = 0;

  walkSqlWithQuoteAndDepth(expression, (index) => {
    if (
      expression.slice(index, index + upperOperator.length).toUpperCase() === upperOperator &&
      isSqlWordBoundary(expression[index - 1]) &&
      isSqlWordBoundary(expression[index + upperOperator.length])
    ) {
      parts.push(expression.slice(partStart, index).trim());
      partStart = index + upperOperator.length;
    }
  });

  if (parts.length === 0) {
    return null;
  }

  const tail = expression.slice(partStart).trim();
  if (tail) {
    parts.push(tail);
  }

  return parts.length > 1 ? parts : null;
}

function parseSqlLogicalExpressionNode(expression: any, inheritedCubeParams: any = []): any {
  const normalized = stripOuterParentheses(expression);

  const orParts = splitByTopLevelLogicalOperator(normalized, 'OR');
  if (orParts) {
    return {
      operator: 'or',
      values: orParts.map((part) => parseSqlLogicalExpressionNode(part, inheritedCubeParams))
    };
  }

  const andParts = splitByTopLevelLogicalOperator(normalized, 'AND');
  if (andParts) {
    return {
      operator: 'and',
      values: andParts.map((part) => parseSqlLogicalExpressionNode(part, inheritedCubeParams))
    };
  }

  const conditionCubeParams = extractCubeParamsFromSql(normalized);
  const expressionCubeParams = conditionCubeParams.length ? conditionCubeParams : inheritedCubeParams;

  return {
    type: 'condition',
    definition: normalized,
    expression: toSqlFunctionExpression(normalized, expressionCubeParams)
  };
}

function normalizeSqlLogicalExpressionInput(expressionOrDefinition: any): any {
  if (typeof expressionOrDefinition === 'string') {
    const trimmed = expressionOrDefinition.trim();
    if (!trimmed) {
      return null;
    }

    const withoutDefinitionPrefix = trimmed.startsWith('definition:')
      ? trimmed.slice('definition:'.length).trim()
      : trimmed;

    const isWrappedBySingleQuote =
      withoutDefinitionPrefix.startsWith('\'') && withoutDefinitionPrefix.endsWith('\'');
    const isWrappedByDoubleQuote =
      withoutDefinitionPrefix.startsWith('"') && withoutDefinitionPrefix.endsWith('"');
    const maybeUnwrappedJson = (isWrappedBySingleQuote || isWrappedByDoubleQuote)
      ? withoutDefinitionPrefix.slice(1, -1).trim()
      : withoutDefinitionPrefix;
    const jsonInput = (
      (maybeUnwrappedJson.startsWith('{') && maybeUnwrappedJson.endsWith('}')) ||
      (maybeUnwrappedJson.startsWith('[') && maybeUnwrappedJson.endsWith(']'))
    ) ? maybeUnwrappedJson : withoutDefinitionPrefix;

    const parseCandidates = [jsonInput];
    if (jsonInput.includes('\\\'')) {
      parseCandidates.push(jsonInput.replace(/\\'/g, '\''));
    }

    for (const candidate of parseCandidates) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed?.expr?.sql && typeof parsed.expr.sql === 'string') {
          const sqlExpression = parsed.expr.sql.trim();
          const cubeParams = Array.isArray(parsed.expr.cubeParams)
            ? parsed.expr.cubeParams
            : extractCubeParamsFromSql(sqlExpression);
          return {
            sqlExpression,
            cubeParams
          };
        }
        if (parsed?.sql && typeof parsed.sql === 'string') {
          const sqlExpression = parsed.sql.trim();
          const cubeParams = Array.isArray(parsed.cubeParams)
            ? parsed.cubeParams
            : extractCubeParamsFromSql(sqlExpression);
          return {
            sqlExpression,
            cubeParams
          };
        }
      } catch (e) {
        // Ignore parse errors and try fallback candidates.
      }
    }

    const sqlExpression = withoutDefinitionPrefix.trim();
    return {
      sqlExpression,
      cubeParams: extractCubeParamsFromSql(sqlExpression)
    };
  }

  if (expressionOrDefinition && typeof expressionOrDefinition === 'object') {
    if (typeof expressionOrDefinition.expr?.sql === 'string') {
      const sqlExpression = expressionOrDefinition.expr.sql.trim();
      const cubeParams = Array.isArray(expressionOrDefinition.expr.cubeParams)
        ? expressionOrDefinition.expr.cubeParams
        : extractCubeParamsFromSql(sqlExpression);
      return {
        sqlExpression,
        cubeParams
      };
    }
    if (typeof expressionOrDefinition.sql === 'string') {
      const sqlExpression = expressionOrDefinition.sql.trim();
      const cubeParams = Array.isArray(expressionOrDefinition.cubeParams)
        ? expressionOrDefinition.cubeParams
        : extractCubeParamsFromSql(sqlExpression);
      return {
        sqlExpression,
        cubeParams
      };
    }
  }

  return null;
}

function isSqlLogicalGroupNode(node: any): any {
  return (
    node &&
    typeof node === 'object' &&
    (node.operator === 'and' || node.operator === 'or') &&
    Array.isArray(node.values)
  );
}

function isSqlLogicalConditionNode(node: any): any {
  return (
    node &&
    typeof node === 'object' &&
    (node.type === 'condition' || typeof node.definition === 'string' || typeof node.sql === 'string')
  );
}

function filterSqlLogicalExpressionNode(node: any, isConditionAllowed: any): any {
  if (!node || typeof node !== 'object') {
    return null;
  }

  if (isSqlLogicalGroupNode(node)) {
    const filteredValues = node.values
      .map((childNode) => filterSqlLogicalExpressionNode(childNode, isConditionAllowed))
      .filter(Boolean);

    if (!filteredValues.length) {
      return null;
    }

    if (filteredValues.length === 1) {
      return filteredValues[0];
    }

    return {
      ...node,
      values: filteredValues
    };
  }

  if (!isSqlLogicalConditionNode(node)) {
    return null;
  }

  const normalizedDefinition = typeof node.definition === 'string'
    ? node.definition.trim()
    : (typeof node.sql === 'string' ? node.sql.trim() : '');
  if (!normalizedDefinition) {
    return null;
  }

  const { sql: _deprecatedSql, ...nodeWithoutDeprecatedSql } = node;
  const expressionCubeParams = extractCubeParamsFromSql(normalizedDefinition);

  const normalizedConditionNode = {
    ...nodeWithoutDeprecatedSql,
    type: 'condition',
    definition: normalizedDefinition,
    expression: Array.isArray(node.expression)
      ? node.expression
      : toSqlFunctionExpression(normalizedDefinition, expressionCubeParams)
  };

  const backwardCompatibleNode = {
    ...normalizedConditionNode,
    sql: normalizedConditionNode.definition
  };

  return isConditionAllowed(backwardCompatibleNode) ? normalizedConditionNode : null;
}

const instanceMethods = {
  /**
   * Check if a member was used in the query evaluation.
   * 
   * This method is part of the member collection infrastructure which has 3 levels:
   * 
   * Level 1: collectFrom(membersToCollectFrom, fn, methodName)
   *   - Core method that REQUIRES objects with getMembers() method
   *   - Maps: [{ getMembers: () => [...] }] -> [...] -> applies fn
   *   - Used internally for traversing symbols
   * 
   * Level 2: collectFromMembers(excludeTimeDimensions, fn, methodName)
   *   - Wrapper that converts simple member arrays to proper interface
   *   - Takes this.measures, this.dimensions, etc.
   *   - Wraps them with getMembers() for collectFrom()
   * 
   * Level 3: collectMemberNamesFor(fn), collectUsedMembersFromQuery(), etc.
   *   - High-level specialized collectors
   *   - Call collectFromMembers() internally
   *   - Provide domain-specific collection logic
   * 
   * This method uses collectUsedMembersFromQuery() which properly delegates to
   * collectFromMembers() to ensure all members are correctly collected.
   * 
   * @param {string} cubeName The cube name
   * @param {string} memberName The member name
   * @returns {boolean} true if the member was used, false otherwise
   */
  isMemberUsed(this: any, cubeName: any, memberName: any): any {
    try {
      if (!cubeName || !memberName) {
        return false;
      }

      const usedMembers = this.collectUsedMembersFromQuery();
      const memberPath = this.cubeEvaluator.pathFromArray([cubeName, memberName]);
      // Resolve to final alias member for proper matching

      const { memberPath: normalizedPath } = this.resolveToFinalAliasMember(memberPath);

      if (Array.isArray(usedMembers) && usedMembers.some(m => m.toLowerCase() === normalizedPath)) {
        return true;
      }

      // Check if member is used as dependency in expression members (SQL pushdown)
      const expressionMembers = this.findExpressionMembersWithDependency(memberPath);
      return expressionMembers.length > 0;
    } catch (error) {
      // If any error occurs during collection, return false as safe default
      // This prevents cascading errors in user code
      return false;
    }
  },

  /**
   * Get all filters for a specific member, preserving AND/OR structure.
   * Removes all other members but keeps the nesting structure intact.
   * @param {string} cubeName The cube name
   * @param {string} memberName The member name
   * @returns {Object|null} Filter object with only this member's filters, or null if none
   */
  getMemberFilters(this: any, cubeName: any, memberName: any): any {
    if (!this.options || !Array.isArray(this.options.filters) || this.options.filters.length === 0) {
      return null;
    }

    const memberPath = this.cubeEvaluator.pathFromArray([cubeName, memberName]);
    // Resolve to final alias member for proper matching (case-insensitive)
    const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(memberPath);

    // Check filters for the member itself
    let result = this.extractMemberFiltersRecursive(this.options.filters, resolvedPath);

    // Also check filters for expression members where this member is a dependency (SQL pushdown)
    /*const expressionMembers = this.findExpressionMembersWithDependency(memberPath);
    for (const expr of expressionMembers) {
      // expressionName is already lowercase from findExpressionMembersWithDependency
      const exprFilters = this.extractMemberFiltersRecursive(this.options.filters, expr.expressionName.toLowerCase());
      if (exprFilters) {
        result = result ? { and: [result, exprFilters] } : exprFilters;
      }
    }*/

    return result || null;
  },

  /**
   * Resolve a member path to its final aliasMember by following the chain.
   * Returns the original path if no aliasMember exists.
   * @param {string} memberPath
   * @returns {string}
   */
  resolveToFinalAliasMember(this: any, memberPath: any): any {
    if (!memberPath || typeof memberPath !== 'string') {
      return { memberPath: memberPath };
    }

    let resolvedPath;

    try {
      const member = this.cubeEvaluator.byPathAnyType(memberPath);

      if(this.cubeEvaluator.cubeFromPath(memberPath).isView) {
        resolvedPath = member.aliasMember;
      } else {
        resolvedPath = memberPath;
      }
    } catch {
      resolvedPath = memberPath;
    }

    return { memberPath: resolvedPath.toLowerCase() };
  },

  /**
   * Find expression members in the query where the given member is a dependency.
   * Used for SQL pushdown where members don't have traditional member paths.
   * @param {string} memberPath - The member path to check as dependency
   * @returns {Array<{expressionName: string, dependencies: string[]}>} Expression members info
   */
  findExpressionMembersWithDependency(this: any, memberPath: any): any {
    if (!memberPath || typeof memberPath !== 'string') {
      return [];
    }

    const { memberPath: normalizedPath } = this.resolveToFinalAliasMember(memberPath);
    const result = [];

    const checkMembers = (members: any) => {
      (members || []).forEach(member => {
        if (member.expression && typeof member.expression === 'function') {
          const expressionCubeName = member.expressionCubeName || member.cubeName;
          try {
            const { pathReferencesUsed } = this.cubeEvaluator.collectUsedCubeReferences(
              expressionCubeName,
              member.expression
            );
            const dependencies = pathReferencesUsed.map(pathArray => {
              const depPath = this.cubeEvaluator.pathFromArray(pathArray);
              const { memberPath: normalizedPath } = this.resolveToFinalAliasMember(depPath);
              return normalizedPath;
            });

            if (dependencies.includes(normalizedPath)) {
              const expressionName = member.expressionName ||
                (member.cubeName && member.name ? `${member.cubeName}.${member.name}` : null);
              if (expressionName) {
                result.push({ expressionName, dependencies });
              }
            }
          } catch {
            // Ignore errors
          }
        }
      });
    };

    checkMembers(this.dimensions);
    checkMembers(this.timeDimensions);
    checkMembers(this.measures);

    return result;
  },

  /**
   * Recursively extract filters for a specific member, preserving AND/OR structure.
   * @private
   */
  extractMemberFiltersRecursive(this: any, filters: any, targetMemberPath: any): any {
    if (!filters) {
      return null;
    }

    // Handle array of filters
    if (Array.isArray(filters)) {
      const extracted = filters
        .map(f => this.extractMemberFiltersRecursive(f, targetMemberPath))
        .filter(f => f !== null);
      
      return extracted.length > 0 ? extracted : null;
    }

    // Handle AND condition
    if (filters.and) {
      const extracted = filters.and
        .map(f => this.extractMemberFiltersRecursive(f, targetMemberPath))
        .filter(f => f !== null);
      
      if (extracted.length === 0) {
        return null;
      }

      return { and: extracted };
    }

    // Handle OR condition
    if (filters.or) {
      const extracted = filters.or
        .map(f => this.extractMemberFiltersRecursive(f, targetMemberPath))
        .filter(f => f !== null);
      
      if (extracted.length === 0) {
        return null;
      }
      
      return { or: extracted };
    }

    // Handle single filter
    const filterMember = filters.member || filters.dimension;
    if (filterMember) {
      // Resolve to final alias member for proper matching (case-insensitive)
      const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(filterMember);
      if (resolvedPath === targetMemberPath) {
        // Return the filter without modifying it
        return { ...filters };
      }
    }

    return null;
  },

  /**
   * Get the used granularity for a time dimension member.
   * @param {string} cubeName The cube name
   * @param {string} memberName The time dimension name
   * @returns {string|null} The granularity string (e.g., 'day', 'month') or null if not used
   */
  getUsedGranularity(this: any, cubeName: any, memberName: any): any {
    if (!this.timeDimensions || this.timeDimensions.length === 0) {
      return null;
    }

    const memberPath = this.cubeEvaluator.pathFromArray([cubeName, memberName]);
    // Resolve to final alias member for proper matching (case-insensitive)
    const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(memberPath);

    // Find the time dimension that matches the member path and has a granularity
    const timeDimension = this.timeDimensions.find(td => {
      // Check regular dimension path
      if (td.dimension) {
        const { memberPath: resolvedTdPath } = this.resolveToFinalAliasMember(td.dimension);
        if (resolvedTdPath === resolvedPath) {
          return true;
        }
      }
      // Check expression time dimension dependencies (SQL pushdown)
      if (td.expression && typeof td.expression === 'function') {
        const expressionCubeName = td.expressionCubeName || td.cubeName;
        try {
          const { pathReferencesUsed } = this.cubeEvaluator.collectUsedCubeReferences(
            expressionCubeName,
            td.expression
          );
          const dependencies = pathReferencesUsed.map(pathArray => {
            const depPath = this.cubeEvaluator.pathFromArray(pathArray);
            const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(depPath);
            return resolvedPath;
          });
          if (dependencies.includes(resolvedPath)) {
            return true;
          }
        } catch {
          // Ignore errors
        }
      }
      return false;
    });

    if (timeDimension && timeDimension.granularity) {
      return timeDimension.granularity;
    }

    return null;
  },

  registerSubQueryPreAggregations(this: any, subQuery: any): any {
    const desc = subQuery?.preAggregations?.preAggregationsDescription?.();
    if (desc?.length) {
      this.extraPreAggregations.push(...desc);
    }
  },

  /**
   * Raw list of the constituent subqueries this query decomposes into: the main
   * body plus each correlated subquery, each as { member, preAgg: <tableName>|null }.
   * Source data only — coverage / partial / hit-rate are computed downstream in
   * the monitoring pipeline, not here. Deduplicated by member so it's idempotent
   * if SQL generation runs more than once.
   */
  subqueriesList(this: any): any {
    let mainPreAgg = null;
    try {
      const localDesc = this.preAggregations.preAggregationsDescriptionLocal();
      mainPreAgg = localDesc[0]?.tableName ?? null;
    } catch (e) {
      // best-effort: leave main as unknown/raw
    }
    const parts = [{ member: '__main__', preAgg: mainPreAgg }, ...this.subqueries];
    const seen = new Set();
    return parts.filter(p => {
      if (seen.has(p.member)) return false;
      seen.add(p.member);
      return true;
    });
  },

  compileSubQueryWithPreAggregations(this: any, options: any, exportAnnotatedSql: any): any {
    const subQuery = this.newSubQuery(options);
    this.registerSubQueryPreAggregations(subQuery);
    return subQuery.buildSqlAndParams(exportAnnotatedSql);
  },

  /**
   * Build correlated subquery for measures with correlatedQuery configuration.
   * 
   * ## Overview
   * 
   * Correlated subqueries allow measures to reference data from related queries with different
   * filtering or grouping. This method handles:
   * - Dimension remapping between main query and subquery
   * - Expression dimensions (computed dimensions with dependencies)
   * - Filter transformation and validation
   * - Partial filter exclusion and required dimension validation
   * 
   * ## Expression Dimensions
   * 
   * Expression dimensions are computed dimensions defined by JavaScript functions:
   * ```javascript
   * {
   *   expression: (orders) => orders.total / orders.count,
   *   expressionName: 'Orders.avgPrice',
   *   cubeName: 'Orders'
   * }
   * ```
   * 
   * Key concepts:
   * - **expressionName**: Arbitrary identifier for the expression dimension
   * - **dependencies**: Real dimension paths used in the expression (extracted automatically)
   * - **remapping**: Expression can be remapped to different cube with new cubeName
   * 
   * ## WHERE Clause Structure
   * 
   * For expression dimensions in WHERE clause:
   * - **Left side**: Column alias from subquery (e.g., `subquery.activity_avgprice`)
   * - **Right side**: SQL expression from main query (e.g., `orders.total / orders.count`)
   * 
   * Example:
   * ```sql
   * WHERE subquery.activity_avgprice = orders.total / orders.count
   * ```
   * 
   * ## Usage Examples
   * 
   * ### Example 1: Expression Dimension with Dependencies
   * 
   * ```javascript
   * correlatedQuery: {
   *   allowedDimensions: [
   *     ['Activity.avgPrice', 'Orders.avgPrice'],  // Expression dimension
   *     ['Activity.total', 'Orders.total'],        // Required dependency
   *     ['Activity.count', 'Orders.count']         // Required dependency
   *   ]
   * }
   * ```
   * 
   * Result:
   * - SubQuery creates expression dimension `Activity.avgPrice` with `cubeName: 'Activity'`
   * - WHERE clause: `subquery.activity_avgprice = orders.total / orders.count`
   * - Expression function evaluates in Activity cube context
   * 
   * ### Example 2: Expression Dimension in Filters
   * 
   * ```javascript
   * filters: [{
   *   dimension: {
   *     expression: (orders) => orders.total / orders.count,
   *     expressionName: 'Orders.avgPrice'
   *   },
   *   operator: 'gt',
   *   values: [100]
   * }]
   * 
   * correlatedQuery: {
   *   allowedDimensions: [
   *     ['Activity.avgPrice', 'Orders.avgPrice'],
   *     ['Activity.total', 'Orders.total'],
   *     ['Activity.count', 'Orders.count']
   *   ]
   * }
   * ```
   * 
   * Result:
   * - Filter transforms to Activity cube context
   * - SubQuery WHERE: `(activity.total / activity.count) > 100`
   * - All dependencies must be in allowedDimensions
   * 
   * ### Example 3: Dependencies Without Expression
   * 
   * ```javascript
   * correlatedQuery: {
   *   allowedDimensions: [
   *     ['Activity.total', 'Orders.total'],
   *     ['Activity.count', 'Orders.count']
   *   ]
   * }
   * ```
   * 
   * Result:
   * - Only dependencies are added to subQuery (as regular dimensions)
   * - Expression dimension NOT created automatically
   * - Filters on expression dimension will fail validation
   * 
   * ### Example 4: Exclude Filters
   * 
   * ```javascript
   * correlatedQuery: {
   *   allowedDimensions: ['Orders.status', 'Orders.createdAt'],
   *   excludeFilters: ['Orders.createdAt']  // Remove date filters in subquery
   * }
   * ```
   * 
   * Result:
   * - `Orders.createdAt` included in subQuery dimensions
   * - Date filters on `Orders.createdAt` excluded from subQuery
   * - For timeDimensions: dateRange and boundaryDateRange set to null
   * 
   * ### Example 5: Partial Coverage Validation
   * 
   * ```javascript
   * // INVALID - will throw error:
   * correlatedQuery: {
   *   allowedDimensions: [
   *     ['Activity.total', 'Orders.total']  // Missing Orders.count!
   *   ],
   *   excludeFilters: ['Orders.total']  // Only one dependency
   * }
   * ```
   * 
   * Error: Expression dimension 'Orders.avgPrice' depends on [orders.total, orders.count],
   * but only some dependencies are in excludeFilters/allowedDimensions.
   * 
   * ## Validation Rules
   * 
   * 1. **Same Cube Dependencies**: All dependencies of expression must be from same cube
   * 2. **No Partial Coverage**: Either include ALL dependencies or NONE
   * 3. **Consistent Remapping**: When remapping to different cube, all dependencies
   *    must map to same target cube
   * 4. **Type Compatibility**: Left and right dimensions must have compatible types
   * 5. **No Nested Correlation**: calculateMeasures cannot contain correlated measures
   * 
   * @param {Object} correlatedQuery - Configuration for correlated subquery
   * @param {Array} correlatedQuery.allowedDimensions - Dimensions allowed in subquery with optional remapping
   *   Format: ['dim1', 'dim2'] or [['leftDim', 'rightDim'], ['leftDim', 'rightDim', '>']]
   * @param {Array} correlatedQuery.calculateMeasures - Measures to calculate in subquery
   * @param {Array} correlatedQuery.excludeFilters - Dimensions whose filters should be excluded
   * @param {Array} correlatedQuery.filtersRequiresDimension - Dimensions that require selection when filtered
   * @param {Array} correlatedQuery.includeFilters - Additional filters to include in subquery
   * @param {Object} correlatedQuery.optionOverrides - Options to override in subquery
   * @param {string} correlatedQuery.subQueryAlias - Custom alias for subquery
   * @param {boolean} [correlatedQuery.asJoin=false] - When true, adds subquery as LEFT JOIN instead of inline correlated subquery.
   *   Generates: LEFT JOIN (subQuerySql) AS subQueryAlias ON correlatedWhereClause
   * @param {string} [correlatedQuery.joinType='LEFT'] - Join type when asJoin is true ('LEFT' or 'INNER')
   * @param {string} cubeName - Name of the cube containing the measure
   * @param {string} memberName - Name of the measure being processed
   * 
   * @returns {Object} Object containing:
   *   - sql: SQL string for the subquery
   *   - subQueryAlias: Alias for the subquery
   *   - correlatedWhereClause: WHERE clause for correlation
   *   - asJoin: boolean indicating if this should be used as a JOIN
   *   - joinItem: (only when asJoin=true) Pre-built join item {sql, alias, on, joinType}
   */
  buildCorrelatedSubQuery(this: any, correlatedQuery: any, cubeName: any, memberName: any): any {
    // ============================================================================
    // STEP 1: Helper functions and utilities
    // ============================================================================
    
    /**
     * Normalize allowedDimensions array to unified format
     * Handles multiple input formats and converts to consistent structure
     * 
     * Input formats:
     * - 'dimension' -> { left: 'dimension', right: 'dimension', operator: '=' }
     * - ['dimension'] -> { left: 'dimension', right: 'dimension', operator: '=' }
     * - ['dimension', '>'] -> { left: 'dimension', right: 'dimension', operator: '>' }
     * - [['left', 'right']] -> { left: 'left', right: 'right', operator: '=' }
     * - [['left', 'right'], '>'] -> { left: 'left', right: 'right', operator: '>' }
     *
     * Optional 3rd element: a "compareWith" substitute column used ONLY in the
     * correlated WHERE/JOIN comparison, while the original (left/right) dimension
     * is what's actually presented/grouped in the queries. Useful when the
     * presented dimension can't be compared with the chosen operator
     * (e.g. a textual bucket label '[0-1]') but a companion column can
     * (e.g. a numeric interval-start). Forms:
     * - ['label', '<=', 'start']                           -> shorthand: same as [['label','label'], '<=', 'start']
     * - [['label','label'], '<=', 'start']                 -> compare on 'start' on both sides
     * - [['label','label'], '<=', ['leftStart','rightStart']] -> compare on different names per side
     */
    const normalizeAllowedDimensions = (dims: any) =>
      (Array.isArray(dims) ? dims : [])
        .map((item) => {
          if (!Array.isArray(item)) {
            return { leftDimension: item, rightDimension: item, operator: '=', compareLeftDimension: null, compareRightDimension: null };
          }

          const [first, operator = '=', compareWith] = item;

          // Parse optional compareWith substitute pair
          let compareLeftDimension = null;
          let compareRightDimension = null;
          if (compareWith != null) {
            if (Array.isArray(compareWith)) {
              const [cl, cr = cl] = compareWith;
              compareLeftDimension = cl;
              compareRightDimension = cr;
            } else {
              compareLeftDimension = compareWith;
              compareRightDimension = compareWith;
            }
          }

          if (Array.isArray(first)) {
            const [leftDimension, rightDimension = leftDimension] = first;
            return { leftDimension, rightDimension, operator, compareLeftDimension, compareRightDimension };
          }

          return { leftDimension: first, rightDimension: first, operator, compareLeftDimension, compareRightDimension };
        })
        .filter(d => d.leftDimension && d.rightDimension);

    /**
     * Get dimension type by path
     * @returns {string|undefined} Dimension type ('time', 'string', 'number', etc.) or undefined
     */
    const getDimensionType = (path: any) => {
      try {
        return this.cubeEvaluator.dimensionByPath(path)?.type;
      } catch {
        return undefined;
      }
    };

    /**
     * Extract cube name from dimension path
     * @example getCubeName('Orders.total') => 'Orders'
     * @example getCubeName('orders.total') => 'orders'
     */
    const getCubeName = (dimensionPath: any) => {
      if (!dimensionPath) return null;
      const parts = dimensionPath.split('.');
      return parts.length > 1 ? parts[0] : null;
    };

    /**
     * Extract all member paths used inside an expression function
     * Uses Cube.js collectUsedCubeReferences to analyze expression dependencies
     * Returns normalized paths (lowercase, without join hints) for consistent comparison
     * 
     * @param {Function} expressionFunc - Expression function to analyze
     * @param {string} expressionCubeName - Cube name for expression context
     * @returns {Array<string>} Array of normalized dependency paths
     * 
     * @example
     * expression: (orders) => orders.total / orders.count
     * returns: ['orders.total', 'orders.count']
     */
    const getExpressionDependencies = (expressionFunc: any, expressionCubeName: any) => {
      if (typeof expressionFunc !== 'function') {
        return [];
      }

      try {
        const { pathReferencesUsed } = this.cubeEvaluator.collectUsedCubeReferences(
          expressionCubeName,
          expressionFunc
        );
        
        // Normalize each dependency: remove join hints and lowercase
        return pathReferencesUsed.map(pathArray => {
          const pathString = this.cubeEvaluator.pathFromArray(pathArray);
          const { memberPath } = this.resolveToFinalAliasMember(pathString);
          // const { path } = this.cubeEvaluator.constructor.joinHintFromPath(resolvedPath);
          return memberPath;
        });
      } catch {
        return [];
      }
    };

    /**
     * Normalize dimension path from string or expression object
     * Removes join hints and converts to lowercase for consistent comparison
     * 
     * @param {string|Object} dim - Dimension string or expression object
     * @returns {string|null} Normalized path
     * 
     * @example
     * 'Orders[join_hint].total' => 'orders.total'
     * 'Orders.total' => 'orders.total'
     * { expression: ..., expressionName: 'Orders.avgPrice' } => 'orders.avgprice'
     */
    const normalizeDimensionPath = (dim: any) => {
      if (typeof dim === 'string') {
        const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(dim);
        // const { path } = this.cubeEvaluator.constructor.joinHintFromPath(resolved);
        return resolvedPath;
      }

      if (dim?.expression) {
        const expressionName = dim.expressionName || dim.name;
        if (!expressionName) return null;
        // expressionName is synthetic (no join hints), just lowercase
        return expressionName.toLowerCase();
      }

      return null;
    };

    /**
     * Collect dimensions/timeDimensions metadata including expression dependencies
     * 
     * Strategy:
     * - For expression dimensions: Create separate entry for EACH dependency
     * - For regular dimensions: Create single entry with dimension path
     * 
     * This allows:
     * 1. Finding expression dimensions by their dependency paths
     * 2. Validating partial coverage of dependencies
     * 3. Consistent lookup structure for both regular and expression dimensions
     * 
     * @param {Array} dimensionsArray - Array of dimension objects from this.dimensions or this.timeDimensions
     * @returns {Array<Object>} Array of metadata objects
     * 
     * Metadata object structure:
     * {
     *   path: string,              // Normalized path (dependency for expressions, dimension for regular)
     *   original: Object,          // Original dimension object
     *   isExpression: boolean,     // True if this is expression dimension
     *   expressionName: string,    // Normalized expression name (for expressions only)
     *   allDependencies: Array     // All dependencies for this expression (for expressions only)
     * }
     * 
     * @example
     * Input: [
     *   { dimension: 'Orders.total' },
     *   { expression: (o) => o.total / o.count, expressionName: 'Orders.avgPrice' }
     * ]
     * 
     * Output: [
     *   { path: 'orders.total', isExpression: false, ... },
     *   { path: 'orders.total', isExpression: true, expressionName: 'orders.avgprice', allDependencies: [...] },
     *   { path: 'orders.count', isExpression: true, expressionName: 'orders.avgprice', allDependencies: [...] }
     * ]
     */
    const collectDimensionsMetadata = (dimensionsArray: any, type: any) => {
      const result = [];
      
      (dimensionsArray || []).forEach(dimObj => {
        const isExpression = !!dimObj.expression;

        if (isExpression) {
          if (dimObj.expression) {
            const expressionCubeName = dimObj.expressionCubeName || dimObj.cubeName;
            const dependencies = getExpressionDependencies(dimObj.expression, expressionCubeName);

            result.push({
              path: dimObj.expressionName,
              type: type,
              original: dimObj,  // Store BaseDimension instance with dimensionSql() method
              isExpression: true,
              allDependencies: dependencies
            });
          }
        } else {
          // Regular dimension
          let path = dimObj.dimension;
          if (path) {
            const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(path);
            // const { path: normalizedPath } = this.cubeEvaluator.constructor.joinHintFromPath(resolvedPath);
            // const { memberPath: resolvedDimensionPath } = this.resolveToFinalAliasMember(dimObj.dimension);
            
            result.push({
              path: resolvedPath,
              type: type,
              original: dimObj,
              isExpression: false,
              allDependencies: [resolvedPath]
            });
          }
        }
      });
      
      return result;
    };

    /**
     * Extract path from dimension object
     * Handles both regular dimensions (string) and expression dimensions (object)
     * 
     * Used in correlatedWhereClause to compare dimension objects from subQuery/mainQuery
     */
    const extractDimensionPath = (dimObj: any) => {
      if (typeof dimObj === 'string') return dimObj;
      if (dimObj.expression) {
        return dimObj.expressionName;
      }
      return dimObj.dimension;
    };

    /**
     * Find expression dimension metadata by expressionName
     * Searches both dimensions and timeDimensions maps
     * 
     * @param {string} expressionName - Name of expression dimension to find
     * @returns {Object|null} Metadata object with type field ('dimension' or 'time') or null
     * 
     * @example
     * findExpressionDimensionByName('Orders.avgPrice')
     * returns: { path: 'orders.total', original: {...}, isExpression: true, type: 'dimension', ... }
     */
    const findExpressionDimensionByName = (expressionName: any) => {
      const normalizedName = expressionName.toLowerCase();
      
      // Search in dimensions
      for (const itemsArray of mainQueryContext.dimensions.map.values()) {
        const expressionItem = itemsArray.find(item => 
          item.isExpression && item.expressionName === normalizedName
        );
        if (expressionItem) return { ...expressionItem, type: 'dimension' };
      }
      
      // Search in timeDimensions
      for (const itemsArray of mainQueryContext.timeDimensions.map.values()) {
        const expressionItem = itemsArray.find(item => 
          item.isExpression && item.expressionName === normalizedName
        );
        if (expressionItem) return { ...expressionItem, type: 'time' };
      }
      
      return null;
    };

    // ============================================================================
    // STEP 2: Validate input parameters
    // ============================================================================
    
    const allowedDimensions = normalizeAllowedDimensions(correlatedQuery?.allowedDimensions);
    const calculateMeasures = correlatedQuery?.calculateMeasures;
    const hasAllowedDimensions = allowedDimensions.length > 0;
    const hasCalculateMeasures = Array.isArray(calculateMeasures) && calculateMeasures.length > 0;
    
    if (!hasCalculateMeasures && !hasAllowedDimensions) {
      throw new UserError(
        `correlatedQuery.allowedDimensions or correlatedQuery.calculateMeasures must be provided for ${cubeName}.${memberName}`
      );
    }

    // ============================================================================
    // STEP 3: Collect and index main query context
    // ============================================================================

    const mainQueryDimensionsMetadata = collectDimensionsMetadata(this.dimensions, 'dimension');
    const mainQueryTimeDimensionsMetadata = collectDimensionsMetadata(this.timeDimensions, 'time');

    /**
     * Main query context structure:
     * 
     * dimensions/timeDimensions:
     *   - set: Set of all paths (includes both regular dimensions and expression dependencies)
     *   - map: Map of path -> array of metadata objects
     * 
     * For regular dimensions: map contains single entry per path
     * For expression dimensions: map contains multiple entries (one per expression using that dependency)
     * 
     * filterMembers: Set of paths used in filters (for existsOnlyInFilters check)
     */
    const mainQueryContext = {
      dimensions: {
        set: new Set(mainQueryDimensionsMetadata.map(item => item.path)),
        map: new Map()
      },
      timeDimensions: {
        set: new Set(mainQueryTimeDimensionsMetadata.map(item => item.path)),
        map: new Map()
      },
      filterMembers: new Set()
    };

    // Build maps: path -> [metadata objects]
    // Array is needed because one path can be both regular dimension AND expression dependency
    const buildContextMap = (metadata: any, contextMap: any) => {
      metadata.forEach(item => {
        if (!contextMap.has(item.path)) {
          contextMap.set(item.path, []);
        }
        contextMap.get(item.path).push(item);
      });
    };

    buildContextMap(mainQueryDimensionsMetadata, mainQueryContext.dimensions.map);
    buildContextMap(mainQueryTimeDimensionsMetadata, mainQueryContext.timeDimensions.map);

    // Collect filter members (dimensions/timeDimensions used in filters)
    const collectFilterMembers = (filter: any) => {
      if (!filter) return;
      if (filter.and) return filter.and.forEach(collectFilterMembers);
      if (filter.or) return filter.or.forEach(collectFilterMembers);

      const member = filter.dimension || filter.member || filter.measure;
      if (member) {
        const normalizedPath = normalizeDimensionPath(member);
        if (normalizedPath) {
          mainQueryContext.filterMembers.add(normalizedPath);
        }
      }
    };

    (this.options.filters || []).forEach(collectFilterMembers);

    // Add timeDimensions with dateRange/boundaryDateRange to filter members
    // These timeDimensions are effectively filtered even without explicit filter
    mainQueryTimeDimensionsMetadata.forEach(({ path, original }) => {
      const td = original.timeDimension || original;
      if (td.dateRange || td.boundaryDateRange) {
        mainQueryContext.filterMembers.add(path);
      }
    });

    // ============================================================================
    // STEP 4: Process and validate configuration options
    // ============================================================================

    const config = {
      includeFilters: Array.isArray(correlatedQuery?.includeFilters) 
        ? correlatedQuery.includeFilters 
        : [],
      excludeFilters: new Set(
        (correlatedQuery?.excludeFilters || [])
          .map(dim => normalizeDimensionPath(dim))
          .filter(Boolean)
      ),
      filtersRequireDimension: new Set(
        (correlatedQuery?.filtersRequiresDimension || [])
          .map(dim => normalizeDimensionPath(dim))
          .filter(Boolean)
      )
    };

    // ============================================================================
    // STEP 5: Validate and normalize allowedDimensions
    // ============================================================================
  
    /**
     * Process each allowedDimension entry:
     * 1. Normalize rightDimension for lookups
     * 2. Check if it's expression dimension (by name)
     * 3. Validate existence in main query
     * 4. Validate type compatibility
     * 
     * Result: Array of validated dimension mappings with metadata
     */
    let validatedAllowedDimensions = allowedDimensions
      .map(({ leftDimension, rightDimension, operator, compareLeftDimension, compareRightDimension }) => {
        const normalizedLeftDimension = normalizeDimensionPath(leftDimension);
        if (!normalizedLeftDimension) return null;

        const normalizedRightDimension = normalizeDimensionPath(rightDimension);
        if (!normalizedRightDimension) return null;

        // Normalize optional compareWith substitute columns.
        // The two sides are independent: the main-query side is just a plain WHERE column
        // reference, while the subquery side must be artificially projected so it survives
        // aggregation and stays referenceable in the join/where. If only one side is given,
        // mirror it to the other (same column name on both sides).
        let normalizedCompareLeftDimension = compareLeftDimension ? normalizeDimensionPath(compareLeftDimension) : null;
        let normalizedCompareRightDimension = compareRightDimension ? normalizeDimensionPath(compareRightDimension) : null;
        if (normalizedCompareLeftDimension && !normalizedCompareRightDimension) {
          normalizedCompareRightDimension = normalizedCompareLeftDimension;
        } else if (normalizedCompareRightDimension && !normalizedCompareLeftDimension) {
          normalizedCompareLeftDimension = normalizedCompareRightDimension;
        }

        // Check if rightDimension is expression dimension by name
        // const expressionMetadata = findExpressionDimensionByName(normalizedLeftDimension);

        // Validate existence
        const existsInMainQuery =
          mainQueryContext.dimensions.set.has(normalizedLeftDimension) ||
          mainQueryContext.timeDimensions.set.has(normalizedLeftDimension);

        const dimensionType = getDimensionType(leftDimension);

        return {
          leftDimension: normalizedLeftDimension,
          rightDimension: normalizedRightDimension,
          compareLeftDimension: normalizedCompareLeftDimension,
          compareRightDimension: normalizedCompareRightDimension,
          operator,
          type: dimensionType,
          isExpressionDimension: false,
          expressionMetadata: null,
          isPresented: existsInMainQuery
        };
      })
      .filter(Boolean)
      .filter(({ leftDimension, rightDimension, compareLeftDimension, compareRightDimension }) => {

        // Validate type compatibility of the presented dimensions
        const leftDimensionType = getDimensionType(leftDimension);
        const rightDimensionType = getDimensionType(rightDimension);

        if (leftDimensionType !== rightDimensionType) {
          throw new UserError(
            `Correlated dimensions '${leftDimension}' and '${rightDimension}' ` +
            `must have the same type but are '${leftDimensionType}' and '${rightDimensionType}'.`
          );
        }

        // compareWith substitute columns are NOT required to be symmetric: a single column
        // is mirrored to both sides upstream, so we never force "both sides". Type
        // compatibility is only checked when both sides resolve to a known dimension type —
        // a substitute may be a plain column without a registered dimension type (it's just
        // a WHERE reference on the main side), and we intentionally don't block that.
        if (compareLeftDimension && compareRightDimension) {
          const compareLeftType = getDimensionType(compareLeftDimension);
          const compareRightType = getDimensionType(compareRightDimension);

          if (compareLeftType && compareRightType && compareLeftType !== compareRightType) {
            throw new UserError(
              `Correlated compareWith dimensions '${compareLeftDimension}' and '${compareRightDimension}' ` +
              `must have the same type but are '${compareLeftType}' and '${compareRightType}'.`
            );
          }
        }

        return true;
      });

    // Create quick-lookup sets
    let allowedSubQueryDimensions = new Set(
      hasAllowedDimensions ? validatedAllowedDimensions.map(d => d.leftDimension) : []
    );

    let allowedRightDimensionsSet = new Set(
      validatedAllowedDimensions.map(d => d.rightDimension)
    );


    // ============================================================================
    // STEP 6: Validate expression dimensions dependencies
    // ============================================================================

    /**
     * Two validation paths:
     * 
     * Path A: Expression dimension explicitly in allowedDimensions (by name)
     *   - Validate all dependencies from same cube
     *   - Validate all dependencies present in allowedDimensions
     *   - Validate cross-cube remapping consistency
     * 
     * Path B: Expression dimension implicitly via dependencies
     *   - Validate no partial coverage
     *   - Validate dependencies don't remap to different cubes
     */

    // Path A: Explicit expression dimensions in allowedDimensions


    /**
     * Auto-include expression dimension in allowedDimensions when all its dependencies are allowed.
     * This keeps correlation symmetric: expression is present on both sides, not just its dependencies.
     */
    const expressionsWithAllDeps = [
        ...(mainQueryDimensionsMetadata || []),
        ...(mainQueryTimeDimensionsMetadata || [])
      ].filter(item => item.isExpression);

    if (hasAllowedDimensions && expressionsWithAllDeps.length) {
      expressionsWithAllDeps.map((exprItem) => {
        const exprName = exprItem?.original?.expressionName;

        // Skip if already explicitly allowed
        if (allowedRightDimensionsSet.has(exprName)) return null;

        if (!exprName) return null;

        return {
          leftDimension: exprName,
          rightDimension: exprName,
          operator: '=',
          type: exprItem.type,
          isExpressionDimension: true,
          expressionMetadata: exprItem,
          isPresented: true
        };

      }).filter(Boolean)
      .forEach(({ rightDimension, leftDimension, isExpressionDimension, expressionMetadata, isPresented, type }) => {
        if (!expressionMetadata) return;
        
        const rightCubeName = expressionMetadata.original.expressionCubeName || expressionMetadata.original.cubeName;
        const leftCubeName = expressionMetadata.original.expressionCubeName || expressionMetadata.original.cubeName;
        
        if (!rightCubeName || !leftCubeName) {
          throw new UserError(
            `Expression dimension '${leftDimension}' must have cube names in both ` +
            `left and right dimensions (format: CubeName.dimensionName).`
          );
        }
        
        // Validate: all dependencies present
        const missingDependencies = expressionMetadata.allDependencies.filter(
          dep => !allowedRightDimensionsSet.has(dep)
        ) || [];

        // Validate: all dependencies present
        const presentedDependencies = expressionMetadata.allDependencies.filter(
          dep => allowedRightDimensionsSet.has(dep)
        ) || [];

        if (missingDependencies.length > 0 && presentedDependencies.length > 0) {
          throw new UserError(
            `Expression dimension '${leftDimension}':'${rightDimension}' requires all its dependencies in allowedDimensions. ` +
            `Missing: [${missingDependencies.join(', ')}].`
          );
        }

        if (presentedDependencies.length == 0) return;

        let operator;

        expressionMetadata.allDependencies.forEach((dep) => {
          const depItem = allowedDimensions.find(
            ({ leftDimension, rightDimension, operator }) => normalizeDimensionPath(leftDimension) == dep
          );

          if(depItem) {
            if(operator) {
              if(depItem.operator != operator) {
                throw new UserError(
                  `Expression dimension '${leftDimension}':'${rightDimension}' must have consistent operators.`
                );
              } else {
                operator = depItem.operator;
              }
            } else {
              operator = depItem.operator;
            }
          }
        });

        if (!operator) {
          throw new UserError(
            `Expression dimension '${leftDimension}':'${rightDimension}' requires opertator.`
          );
        }
        
        validatedAllowedDimensions.push(
          { 
            rightDimension, 
            leftDimension, 
            isExpressionDimension, 
            expressionMetadata, 
            operator: operator,
            type,
            isPresented
          }
        );

        allowedRightDimensionsSet.add(rightDimension);
        allowedSubQueryDimensions.add(rightDimension);
        
      });
    }

    // ============================================================================
    // STEP 7: Validate calculateMeasures
    // ============================================================================

    if (hasCalculateMeasures) {
      calculateMeasures.forEach(measure => {
        if (this.newMeasure(measure).definition()?.correlatedQuery) {
          throw new UserError(
            `Measure '${measure}' in calculateMeasures of '${cubeName}.${memberName}' ` +
            `cannot be correlated (nested correlation not supported).`
          );
        }
      });
    }

    // ============================================================================
    // STEP 8: Build subQuery options base
    // ============================================================================

    const subQueryOptions = {
      ...this.options,
      skipCorrelatedMeasures: true,
      ...(correlatedQuery?.optionOverrides || {})
    };

    // ============================================================================
    // STEP 9: Build dimensions and timeDimensions for subQuery
    // ============================================================================

    const subOriginalTimeDimensionsMetadata = [];
    const subOriginalDimensionsMetadata = [];

    if (hasAllowedDimensions) {
      const subQueryDimensions = [];
      const subQueryTimeDimensions = [];
      const processed = {
        dimensions: new Set(),
        timeDimensions: new Set()
      };

      /**
       * Create expression dimension object for subQuery
       * 
       * Key transformation: Change cubeName to target cube (leftDimension cube)
       * Expression function remains the same - Cube.js resolves dependencies in new context
       * 
       * @example
       * Input:  { expression: (o) => o.total / o.count, expressionName: 'Orders.avgPrice', cubeName: 'Orders' }
       * Output: { expression: (o) => o.total / o.count, expressionName: 'Activity.avgPrice', cubeName: 'Activity' }
       */
      const createExpressionDimension = (expressionMetadata: any) => {
        // original is now a BaseDimension instance
        const baseDim = expressionMetadata?.original;
        if (!baseDim?.expressionCubeName) {
          throw new UserError(
            `Only allowed expression '${baseDim?.expressionName}' with cube references, ` +
            `references ${baseDim?.expressionCubeName}`
          );
        }
        return {
          expression: baseDim.expression,
          cubeName: baseDim.expressionCubeName,
          name: baseDim.expressionName,
          expressionName: baseDim.expressionName,
          definition: baseDim.expression  // For expression dimensions, definition is the expression itself
        };
      };

      /**
       * Add time dimension to subQuery
       * Handles both explicit expression dimensions and implicit dependencies
       */
      const addTimeDimension = (leftDimension, rightDimension, isExpressionDimension, operator, expressionMetadata = null) => {
        if (processed.timeDimensions.has(leftDimension)) return;

        if (expressionMetadata && expressionMetadata?.original && isExpressionDimension) {
            throw new UserError(
              `Expression as time dimension is not supported.`
            );
        } else {
          // Regular dimension or implicit expression dependency
          const leftTdItems = mainQueryContext.timeDimensions.map.get(leftDimension) || [];
          const originalMetadata = leftTdItems.find(item => !item.isExpression);

          if(!isExpressionDimension && originalMetadata) {
              subQueryTimeDimensions.push({
                dimension: rightDimension,
                granularity: originalMetadata.original.granularity,
                dateRange: config.excludeFilters.has(rightDimension) ? null : originalMetadata.original.dateRange,
                boundaryDateRange: config.excludeFilters.has(rightDimension) ? null : originalMetadata.original.boundaryDateRange
            });

            if(originalMetadata.original?.granularity) {
                subOriginalTimeDimensionsMetadata.push({metadata: originalMetadata, dimension: rightDimension, operator: operator});
            }
          } else {
            return;
          }
        }

        processed.timeDimensions.add(leftDimension);
        allowedSubQueryDimensions.add(leftDimension);
      };

      /**
       * Add dimension to subQuery
       * Prefers regular dimensions over expression dependencies when both exist
       */
      const addDimension = (leftDimension, rightDimension, isExpressionDimension, operator, expressionMetadata = null, compareRightDimension = null, compareMainOriginal = null) => {
        if (processed.dimensions.has(leftDimension)) return;

        if (expressionMetadata && expressionMetadata?.original && isExpressionDimension) {
          subQueryDimensions.push(createExpressionDimension(expressionMetadata));
          subOriginalDimensionsMetadata.push({metadata: expressionMetadata, dimension: expressionMetadata.original?.expressionName, operator: operator, compareDimension: null, compareMainOriginal: null});
        } else {
          // Regular dimension - find original metadata from mainQueryContext (same as addTimeDimension)
          const leftDimItems = mainQueryContext.dimensions.map.get(leftDimension) || [];
          const originalMetadata = leftDimItems.find(item => !item.isExpression);

          if (!isExpressionDimension && originalMetadata) {
            subQueryDimensions.push(rightDimension);

            // Project the compareWith substitute column into the subQuery so it can be
            // referenced in the correlated WHERE/JOIN clause (it must be selectable/grouped).
            if (compareRightDimension && compareRightDimension !== rightDimension && !subQueryDimensions.includes(compareRightDimension)) {
              subQueryDimensions.push(compareRightDimension);
            }

            subOriginalDimensionsMetadata.push({metadata: originalMetadata, dimension: rightDimension, operator: operator, compareDimension: compareRightDimension, compareMainOriginal});
          } else {
            return;
          }
        }

        processed.dimensions.add(leftDimension);
        allowedSubQueryDimensions.add(leftDimension);
      };

      // Process all validated allowed dimensions
      validatedAllowedDimensions.forEach(({ leftDimension, rightDimension, isExpressionDimension, expressionMetadata, isPresented, operator, type, compareLeftDimension, compareRightDimension}) => {
        if (isPresented) {
          const isTimeDimension = type === 'time';

          if (isTimeDimension) {
            // compareWith substitution is only supported for regular dimensions
            addTimeDimension(leftDimension, rightDimension, isExpressionDimension, operator, expressionMetadata);
          } else {
            // Build a main-query BaseDimension for the substitute comparison column (if any),
            // so its SQL can be emitted on the main-query side of the comparison.
            let compareMainOriginal = null;
            if (compareLeftDimension) {
              try {
                compareMainOriginal = this.newDimension(compareLeftDimension);
              } catch (e) {
                compareMainOriginal = null;
              }
              if (!compareMainOriginal) {
                throw new UserError(
                  `Correlated compareWith column '${compareLeftDimension}' could not be resolved ` +
                  `for main query side of '${leftDimension}'.`
                );
              }
            }
            addDimension(leftDimension, rightDimension, isExpressionDimension, operator, expressionMetadata, compareRightDimension, compareMainOriginal);
          }
        }
      });

      // Deduplicate string dimensions (a compareWith substitute column may collide with an
      // independently presented dimension). Expression-dimension objects are kept as-is.
      const seenSubDimensions = new Set();
      subQueryOptions.dimensions = subQueryDimensions.filter((d) => {
        if (typeof d !== 'string') return true;
        if (seenSubDimensions.has(d)) return false;
        seenSubDimensions.add(d);
        return true;
      });
      subQueryOptions.timeDimensions = subQueryTimeDimensions;
    }

    // ============================================================================
    // STEP 10: Transform filters for subQuery
    // ============================================================================
    
    const dimensionMapping = new Map(
      validatedAllowedDimensions.map(({ leftDimension, rightDimension }) => 
        [rightDimension, leftDimension]
      )
    );

    /**
     * Check if filter is allowed and transform it for subQuery
     * 
     * Transformation rules:
     * 1. Expression dimension object: Create new object with target cube
     * 2. Regular dimension: Transform via dimensionMapping
     * 
     * Validation:
     * - Check excludeFilters
     * - For expression dimensions: validate all dependencies present
     * - For expression dependencies: validate no partial coverage
     */
    const isFilterAllowed = (filter: any) => {
      if (!filter) return null;

      if (filter.and) {
        const allowedAndFilters = filter.and.map(isFilterAllowed).filter(Boolean);
        return allowedAndFilters.length ? { ...filter, and: allowedAndFilters } : null;
      }

      if (filter.or) {
        const allowedOrFilters = filter.or.map(isFilterAllowed).filter(Boolean);
        return allowedOrFilters.length ? { ...filter, or: allowedOrFilters } : null;
      }

      if (filter.measure) return null;

      const filterMember = filter.dimension || filter.member;
      if (!filterMember) return null;

      const isExpressionObject = typeof filterMember === 'object' && filterMember.expression;
      
      if (isExpressionObject) {
        throw new UserError(
          `Expression as filter is not supported.`
        );
      }

      const normalizedFilterMember = normalizeDimensionPath(filterMember);

      if (config.excludeFilters.has(normalizedFilterMember)) return null;

      // Regular dimension or measure
      const rightMember = validatedAllowedDimensions.find(d => d.leftDimension == normalizedFilterMember)?.rightDimension;

      if (hasAllowedDimensions && rightMember) {

        if (filter.dimension) {
          return {
            ...filter,
            dimension: rightMember
          };
        }

        if (filter.member) {
          return {
            ...filter,
            member: rightMember
          };
        }

      }

      return null;
    };

    subQueryOptions.filters = [
      ...(this.options.filters || []).map(isFilterAllowed).filter(Boolean),
      ...config.includeFilters
    ];

    const transformSegmentForSubQuery = (segment: any) => {
      if (!segment) {
        return null;
      }

      // Keep regular path segments untouched (segment SQL function cannot be safely remapped here).
      if (typeof segment === 'string') {
        throw new UserError(
          `Using segments with correlated queries is not supported.`
        );
      }

      const segmentDefinitionSource = segment.definition;
      let segmentAst;
      try {
        segmentAst = BaseQuery.parseSqlLogicalExpressionTree(segmentDefinitionSource);
      } catch {
        // If a segment is not represented as SQL logical expression, preserve original shape.
        return segment;
      }

      const filteredAst = BaseQuery.filterSqlLogicalExpressionTreeByMemberMapping(segmentAst, {
        normalizeDimensionPath: normalizeDimensionPath,
        isExcludedMember: (member) => config.excludeFilters.has(member),
        mapMember: (member) => dimensionMapping.get(member),
        isMappedMemberAllowed: (member) => allowedSubQueryDimensions.has(member),
        hasAllowedDimensions: hasAllowedDimensions
      });

      const normalizedAst = BaseQuery.filterSqlLogicalExpressionTree(filteredAst);
      if (!normalizedAst) {
        return null;
      }

      const newSegmentSqlDefinition = BaseQuery.serializeSqlLogicalExpressionTree(normalizedAst);
      const cubeParams = extractCubeParamsFromSql(newSegmentSqlDefinition);
      const expressionArray = toSqlFunctionExpression(newSegmentSqlDefinition, cubeParams);
      const newSegmentExpression = Function.constructor.apply(null, expressionArray);
      const segmentAlias = segment.expressionName || segment.name || segment.alias || 'segment';
      const segmentCubeName = segment.cubeName || cubeName;
      const groupingSet = segment.groupingSet == null ? null : segment.groupingSet;

      return {
        ...segment,
        cubeName: segmentCubeName,
        name: segment.name || segmentAlias,
        expressionName: segment.expressionName || segmentAlias,
        expression: newSegmentExpression,
        definition: JSON.stringify({
          cubeName: segmentCubeName,
          alias: segmentAlias,
          expr: {
            type: 'SqlFunction',
            cubeParams,
            sql: newSegmentSqlDefinition
          },
          groupingSet
        })
      };
    };

    subQueryOptions.segments = (this.options.segments || [])
      .map(transformSegmentForSubQuery)
      .filter(Boolean);

    // ============================================================================
    // STEP 11: Set measures for subQuery
    // ============================================================================
    
    subQueryOptions.measures = hasCalculateMeasures ? calculateMeasures : [];

    // ============================================================================
    // STEP 12: Validate filtersRequiresDimension
    // ============================================================================
    
    if (config.filtersRequireDimension.size > 0) {

      const validateRequiredDimension = (rightDimension: any) => {
        if (!rightDimension) return;

        const normalizedRightDimension = normalizeDimensionPath(rightDimension);

        // filtersRequiresDimension wins over excludeFilters. The two lists answer different
        // questions and routinely hold the same dimension (e.g. retention_by_day): the filter
        // must NOT be pushed into the subquery (excludeFilters), yet its presence still
        // REQUIRES the dimension in the main query so the correlated comparison is built.
        // Bailing out on excludeFilters first made this check unreachable for exactly those
        // dimensions it was written for, letting the subquery aggregate uncorrelated.
        const requiresDimension = config.filtersRequireDimension.has(normalizedRightDimension);
        if (!requiresDimension && config.excludeFilters.has(normalizedRightDimension)) return;

        if (hasAllowedDimensions) {
          const leftDimension = dimensionMapping.get(normalizedRightDimension);
          if (!leftDimension || !allowedSubQueryDimensions.has(leftDimension)) return;
        }

        const selected = mainQueryDimensionsMetadata.find(
          item => item?.allDependencies?.includes(normalizedRightDimension)
        );

        if (requiresDimension && !selected) {
          throw new UserError(
            `Filter on '${normalizedRightDimension}' requires dimension selection in main query.`
          );
        }
      };

      (this.options.filters || []).forEach(filter => {
        validateRequiredDimension(filter.dimension || filter.member || filter.measure);
      });
    }

    // ============================================================================
    // STEP 13: Build subQuery and generate SQL
    // ============================================================================
    
    const subQueryAlias = correlatedQuery?.subQueryAlias;
    const escapedSubQueryAlias = this.escapeColumnName(subQueryAlias);

    const subQuery = this.newSubQuery(subQueryOptions);
    this.registerSubQueryPreAggregations(subQuery);

    // Raw fact: which pre-agg (if any) this correlated constituent resolved to.
    // The monitoring pipeline uses it to compute coverage; nothing analytical here.
    try {
      const subDesc = subQuery.preAggregations.preAggregationsDescription();
      this.subqueries.push({ member: memberName, preAgg: subDesc[0]?.tableName ?? null });
    } catch (e) {
      // never let telemetry bookkeeping break SQL generation
    }

    const subQuerySql = `/*\n${JSON.stringify([subQueryOptions], null, 2)}\n*/` + subQuery.buildParamAnnotatedSql();

    // ============================================================================
    // STEP 14: Build pre-aggregation context for main query
    // ============================================================================
    
    let mainQueryAlias;
    let mainQueryRenderedReference;

    const preAggregationForQuery = this.preAggregations?.preAggregationForQuery;
    if (preAggregationForQuery) {
      const effectivePreAggregation = 
        preAggregationForQuery.preAggregation?.type === 'rollupJoin' && 
        preAggregationForQuery.rollupJoin?.length
          ? preAggregationForQuery.rollupJoin[0].fromPreAggObj || preAggregationForQuery
          : preAggregationForQuery;

      const preAggregationReferences = effectivePreAggregation.references || 
                                      preAggregationForQuery.references;
      
      const preAggregationAliasPath = this.cubeEvaluator.pathFromArray([
        effectivePreAggregation.cube, 
        effectivePreAggregation.preAggregationName
      ]);
      mainQueryAlias = this.cubeAlias(preAggregationAliasPath);

      if (preAggregationReferences) {
        const renderedReference = {
          ...(this.preAggregations.dimensionsRenderedReference?.(preAggregationForQuery) || {})
        };

        (preAggregationReferences.timeDimensions || []).forEach(timeDimension => {
          Object.assign(
            renderedReference,
            this.preAggregations.timeDimensionsRenderedReference?.(
              timeDimension.granularity, 
              preAggregationForQuery
            ) || {}
          );
        });

        mainQueryRenderedReference = Object.fromEntries(
          Object.entries(renderedReference)
            .map(([key, value]) => [key, `${mainQueryAlias}.${value}`])
        );
      }
    }

    // ============================================================================
    // STEP 15: Build correlatedWhereClause
    // ============================================================================

    /**
     * Get column alias for dimension in subQuery
     * Mirrors BaseDimension/BaseTimeDimension unescapedAliasName logic
     */
    const getSubQueryColumnName = (metadata: any, dimension: any) => {      
      if (!subQuery) return null;

      const original = metadata?.original;
      if (!original) return null;

      // Expression dimension: same as BaseDimension.unescapedAliasName
      if (original.expressionName) {
        return subQuery.aliasName(original.expressionName);
      }

      // Time dimension with granularity: mirror BaseTimeDimension.unescapedAliasName
      if (original.granularity) {
        const fullName = `${dimension}.${original.granularity}`;

        if (subQuery.options.memberToAlias?.[fullName]) {
          return subQuery.options.memberToAlias[fullName];
        }

        return `${subQuery.aliasName(dimension)}_${original.granularity}`;
      }

      // Regular dimension
      return subQuery.aliasName(dimension);
    };

    /**
     * Get SQL for dimension in main query
     *
     * For expression dimensions: Returns SQL expression (e.g., "orders.total / orders.count")
     * For regular dimensions: Returns column reference (e.g., "orders.total")
     *
     * This is the key difference: Expression dimensions in WHERE clause use their SQL expression,
     * not just a column reference
     */
    const getMainQueryDimensionSql = (original: any) => {
      if (mainQueryAlias && mainQueryRenderedReference) {
        try {
          const rewrittenSql = this.evaluateSymbolSqlWithContext(
            () => original.dimensionSql(),
            { renderedReference: mainQueryRenderedReference, rollupQuery: true }
          );
          if (rewrittenSql != null) {
            return rewrittenSql;
          }
        } catch {
          // If renderedReference causes resolution issues (e.g. expressionName-only keys),
          // fall back to plain dimensionSql without rewrites.
        }
      }

      return original.dimensionSql?.();
    };

    /**
     * Build correlated clause entries (reused for onClause and joinOnClause)
     * Format: subquery.column_alias <operator> main_query.dimension_sql
     */
    const buildClauseEntries = (forceEqualOperator: any) => {
      const clauseEntries = subOriginalTimeDimensionsMetadata.concat(subOriginalDimensionsMetadata)
        .map(({ metadata, dimension, operator, compareDimension, compareMainOriginal }) => {

          // compareWith substitution: present/group by `dimension`, but compare on the
          // substitute column (`compareDimension` in the subquery, `compareMainOriginal`
          // SQL in the main query). Lets e.g. a textual bucket be compared via its
          // numeric companion column.
          if (compareDimension && compareMainOriginal) {
            const compareAlias = subQuery ? subQuery.aliasName(compareDimension) : null;
            if (!compareAlias) return null;
            const compareSubColumn = `${escapedSubQueryAlias}.${this.escapeColumnName(compareAlias)}`;
            const compareMainSql = getMainQueryDimensionSql(compareMainOriginal);
            if (!compareMainSql) return null;
            const compareOperator = forceEqualOperator ? '=' : operator;
            return `${compareSubColumn} ${compareOperator} ${compareMainSql}`;
          }

          const dimensionAlias = getSubQueryColumnName(metadata, dimension);
          if (!dimensionAlias) return null;

          const subQueryColumn = `${escapedSubQueryAlias}.${this.escapeColumnName(dimensionAlias)}`;

          const original = metadata?.original;
          if (!original) return null;

          let mainQuerySql;

          // Expression dimension (SQL pushdown / member expression)
          if (original.expression) {
            try {
              mainQuerySql = this.evaluateSql(original.expressionCubeName, original.expression);
            } catch (e) {
              return null;
            }
          } else {
            if (original.dimensionSql) {
              mainQuerySql = getMainQueryDimensionSql(original);
            } else {
              return null;
            }
          }

          if (!mainQuerySql) return null;

          const effectiveOperator = forceEqualOperator ? '=' : operator;
          return `${subQueryColumn} ${effectiveOperator} ${mainQuerySql}`;
        })
        .filter(Boolean);

      // Deduplicate identical conditions. Dedup is by the full rendered condition string,
      // so a compareWith column that is ALSO listed explicitly collapses only when truly
      // identical (same operator + columns); a different operator yields a distinct condition.
      return [...new Set(clauseEntries)].join(' AND ') || 'true';
    };

    const onClause = buildClauseEntries(false);
    const joinOnClause = buildClauseEntries(true);

    // Raw entries for rebuilding JOIN ON in pre-aggregation context
    const joinOnEntries = subOriginalTimeDimensionsMetadata.concat(subOriginalDimensionsMetadata)
      .map(({ metadata, dimension, compareDimension }) => {
        // When a compareWith substitute is configured, the comparison column is the substitute
        const effectiveDimension = compareDimension || dimension;
        const dimensionAlias = compareDimension
          ? (subQuery ? subQuery.aliasName(compareDimension) : null)
          : getSubQueryColumnName(metadata, dimension);
        if (!dimensionAlias) return null;
        const subQueryColumn = `${escapedSubQueryAlias}.${this.escapeColumnName(dimensionAlias)}`;
        return { subQueryColumn, dimension: effectiveDimension, original: metadata?.original };
      })
      .filter(Boolean);

    // ============================================================================
    // STEP 16: Return result
    // ============================================================================

    const usedDimensions = [...new Set(
      subOriginalTimeDimensionsMetadata.concat(subOriginalDimensionsMetadata)
        .flatMap(({ metadata, dimension, compareDimension }) => {
          const cols = [];
          const col = getSubQueryColumnName(metadata, dimension);
          if (col) cols.push(`${escapedSubQueryAlias}.${this.escapeColumnName(col)}`);
          // Include the compareWith substitute column too — it's projected by the subquery
          if (compareDimension && subQuery) {
            const compareCol = subQuery.aliasName(compareDimension);
            if (compareCol) cols.push(`${escapedSubQueryAlias}.${this.escapeColumnName(compareCol)}`);
          }
          return cols;
        })
        .filter(Boolean)
    )];

    const effectiveMainAlias = mainQueryAlias || this.cubeAlias(cubeName);

    // correlatedJoinClause: mainAlias.col <operator> subQueryAlias.col (both column names from subquery)
    const correlatedJoinClause = [...new Set(
      subOriginalTimeDimensionsMetadata.concat(subOriginalDimensionsMetadata)
        .map(({ metadata, dimension, operator, compareDimension }) => {
          // compareWith substitution: join on the substitute column on both sides
          const dimensionAlias = compareDimension
            ? (subQuery ? subQuery.aliasName(compareDimension) : null)
            : getSubQueryColumnName(metadata, dimension);
          if (!dimensionAlias) return null;
          const escapedCol = this.escapeColumnName(dimensionAlias);
          return `${effectiveMainAlias}.${escapedCol} ${operator} ${escapedSubQueryAlias}.${escapedCol}`;
        })
        .filter(Boolean)
    )].join(' AND ') || 'true';

    // Build joinSql from joinSubQuery template if provided, otherwise fall back to subQuery sql
    const rawSubQuerySql = `(${subQuerySql})`;
    let joinSql = rawSubQuerySql;

    if (correlatedQuery.joinSubQuery && typeof correlatedQuery.joinSubQuery === 'string') {
      joinSql = `(${correlatedQuery.joinSubQuery
        .replace(/\{\{\s*subQuery\s*\}\}/g, rawSubQuerySql)
        .replace(/\{\{\s*subQueryAlias\s*\}\}/g, subQueryAlias)
        .replace(/\{\{\s*correlatedWhereClause\s*\}\}/g, onClause || '1=1')
        .replace(/\{\{\s*correlatedJoinClause\s*\}\}/g, correlatedJoinClause)
        .replace(/\{\{\s*usedDimensions\s*\}\}/g, usedDimensions.join(', '))
        .replace(/\{\{\s*mainAlias\s*\}\}/g, effectiveMainAlias || '')})`;
    }

    return {
      sql: rawSubQuerySql,
      alias: subQueryAlias,
      on: onClause,
      joinOn: joinOnClause,
      joinOnEntries,
      correlatedJoinClause,
      joinSql,
      asJoin: correlatedQuery.asJoin || false,
      joinType: correlatedQuery.joinType || 'LEFT',
      usedDimensions,
      mainAlias: effectiveMainAlias,
    };
  },

  queryContextProxy(this: any): any {
    return BaseQuery.queryContextProxyFromQuery(
      this.measures,
      this.dimensions,
      this.timeDimensions,
      this.segments,
      this.filters,
      this.options
    );
  },

  /**
   * Collects all members used in the query.
   * 
   * @returns {Array<string>} Array of member paths (e.g., ["Orders.count", "Users.name"])
   */
  collectUsedMembersFromQuery(this: any): any {
    try {
      // Use the standard collectFromMembers mechanism which properly handles:
      // 1. Wrapping items with getMembers() interface
      // 2. Caching results
      // 3. Traversing symbols correctly
      return this.collectFromMembers(
        false,
        this.collectMemberNamesFor.bind(this),
        'collectUsedMembersFromQuery'
      );
    } catch (e) {
      // Fallback: if collectFromMembers fails, fall back to direct collection
      // This handles edge cases where the query structure is unusual
      try {
        const usedMembers = [];

        // Safely collect members directly without using collectFromMembers
        const addMemberIfValid = (memberPath: any) => {
          if (typeof memberPath === 'string' && memberPath && !usedMembers.includes(memberPath)) {
            usedMembers.push(memberPath);
          }
        };

        // Collect from direct members
        if (Array.isArray(this.measures)) {
          this.measures.forEach(m => m?.measure && addMemberIfValid(m.measure));
        }
        if (Array.isArray(this.dimensions)) {
          this.dimensions.forEach(d => d?.dimension && addMemberIfValid(d.dimension));
        }
        if (Array.isArray(this.timeDimensions)) {
          this.timeDimensions.forEach(td => td?.dimension && addMemberIfValid(td.dimension));
        }
        if (Array.isArray(this.segments)) {
          this.segments.forEach(s => s?.segment && addMemberIfValid(s.segment));
        }

        return usedMembers;
      } catch (fallbackError) {
        // If all collection attempts fail, return empty array
        return [];
      }
    }
  },

  /**
   * Get categorized members for dynamicSql function
   * @returns {Object} Object with usedMeasures, usedDimensions, usedTimeDimensions, usedFilters
   */
  getCategorizedMembersForDynamicSql(this: any): any {
    const categorized = {
      usedMeasures: [],
      usedDimensions: [],
      usedTimeDimensions: [],
      usedFilters: []
    };

    const resolveMember = (memberPath: any) => {
      if (!memberPath || typeof memberPath !== 'string') {
        return null;
      }
      const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(memberPath);
      return resolvedPath;
    };

    // Helper to categorize a member path
    const categorizeMember = (memberPath: any) => {
      try {
        const pathArray = this.cubeEvaluator.parsePath('measures', memberPath);
        if (this.cubeEvaluator.isMeasure(pathArray)) {
          return 'measure';
        }
      } catch {
        // not a measure
      }

      try {
        const pathArray = this.cubeEvaluator.parsePath('dimensions', memberPath);
        if (this.cubeEvaluator.isDimension(pathArray)) {
          // Check if it's a time dimension
          const dimension = this.cubeEvaluator.dimensionByPath(memberPath);
          if (dimension.type === 'time') {
            return 'time';
          }
          return 'dimension';
        }
      } catch {
        // not a dimension
      }

      return null;
    };

    // Categorize measures
    (this.measures || []).forEach(m => {
      const memberPath = resolveMember(typeof m.measure === 'string' ? m.measure : null);
      if (memberPath) {
        categorized.usedMeasures.push(memberPath);
      }
    });

    // Categorize dimensions
    (this.dimensions || []).forEach(d => {
      const memberPath = resolveMember(typeof d.dimension === 'string' ? d.dimension : null);
      if (memberPath) {
        categorized.usedDimensions.push(memberPath);
      }
    });

    // Categorize time dimensions
    (this.timeDimensions || []).forEach(td => {
      const memberPath = resolveMember(typeof td.dimension === 'string' ? td.dimension : null);
      if (memberPath) {
        categorized.usedTimeDimensions.push(memberPath);
      }
    });

    // Categorize filters
    (this.filters || []).forEach(f => {
      const memberPath = resolveMember(typeof f.measure === 'string' ? f.measure : (typeof f.dimension === 'string' ? f.dimension : null));
      if (memberPath) {
        categorized.usedFilters.push(memberPath);
      }
    });

    // Deduplicate after resolving
    categorized.usedMeasures = [...new Set(categorized.usedMeasures)];
    categorized.usedDimensions = [...new Set(categorized.usedDimensions)];
    categorized.usedTimeDimensions = [...new Set(categorized.usedTimeDimensions)];
    categorized.usedFilters = [...new Set(categorized.usedFilters)];

    return categorized;
  },

  /**
   * Resolve dependencies referenced inside dynamicSql result
   * @param {string} cubeName
   * @param {Function} dynamicSqlFn
   * @param {*} dynamicSqlResult
   * @returns {Array<string>} Array of member paths
   */
  getDynamicSqlDependencies(this: any, cubeName: any, dynamicSqlFn: any, dynamicSqlResult: any): any {
    if (typeof dynamicSqlFn !== 'function') {
      return [];
    }

    try {
      let dynamicSqlResultLocal = dynamicSqlResult;
      if (dynamicSqlResultLocal === undefined) {
        const categorized = this.getCategorizedMembersForDynamicSql();
        dynamicSqlResultLocal = dynamicSqlFn(
          categorized.usedMeasures,
          categorized.usedDimensions,
          categorized.usedTimeDimensions,
          categorized.usedFilters
        );
      }

      // Best-effort: treat argument names of the returned function as member dependencies when they exist on the cube
      const depsFromArgs = [];
      if (typeof dynamicSqlResultLocal === 'function') {
        try {
          const args = this.cubeEvaluator.funcArguments(dynamicSqlResultLocal);
          for (const arg of args) {
            const path = `${cubeName}.${arg}`;
            try {
              this.cubeEvaluator.byPathAnyType(path);
              depsFromArgs.push(path);
            } catch (_e) {
              // ignore non-member args
            }
          }
        } catch (_e) {
          // ignore parsing errors
        }
      }

      const { pathReferencesUsed } = this.cubeEvaluator.collectUsedCubeReferences(
        cubeName,
        dynamicSqlResultLocal
      );

      const deps = [
        ...new Set(
          pathReferencesUsed
            .map(path => this.cubeEvaluator.pathFromArray(path))
            .concat(depsFromArgs)
            // Map view members back to base cube members so rollup matching works with dynamicSql
            .map(path => { 
              const { memberPath: resolvedPath } = this.resolveToFinalAliasMember(path);
              return resolvedPath;
            })
        )
      ];

      // Also register cubes referenced by dynamicSql while collecting cube names (e.g. for pre-aggregation matching)
      const { cubeNames } = this.safeEvaluateSymbolContext();
      if (Array.isArray(cubeNames)) {
        deps.forEach(dep => {
          try {
            const depCube = this.cubeEvaluator.cubeNameFromPath(dep);
            this.pushCubeNameForCollectionIfNecessary(depCube);
          } catch (e) {
            // Best-effort: ignore failures to resolve cube name
          }
        });
      }

      return deps;
    } catch {
      return [];
    }
  },
};

const staticMethods = {
  /**
   * Converts SQL boolean expression into nested JSON tree with AND/OR groups.
   * Input can be:
   * - raw SQL expression string
   * - segment definition object ({ expr: { sql } } or { sql })
   * - JSON string with the same structure
   *
   * Returns:
   * - group node: { operator: 'and'|'or', values: [...] }
   * - leaf node: {
   *     type: 'condition',
   *     definition: '<sql fragment>',
   *     expression: [...cubeParams, 'return `<sql fragment>`']
   *   }
   */
  parseSqlLogicalExpressionTree(this: any, expressionOrDefinition: any): any {
    const normalizedInput = normalizeSqlLogicalExpressionInput(expressionOrDefinition);
    const sqlExpression = normalizedInput?.sqlExpression;
    const cubeParams = normalizedInput?.cubeParams || [];

    if (!sqlExpression) {
      throw new UserError('SQL expression is required to build logical expression tree');
    }

    const syntaxState = walkSqlWithQuoteAndDepth(sqlExpression);
    if (
      syntaxState.hasUnclosedQuote ||
      syntaxState.hasUnclosedTemplatePlaceholder ||
      syntaxState.hasNegativeDepth ||
      syntaxState.depth !== 0
    ) {
      throw new UserError(`Malformed SQL expression: ${sqlExpression}`);
    }

    return parseSqlLogicalExpressionNode(sqlExpression, cubeParams);
  },

  /**
   * Recursively filters SQL logical expression tree.
   * - removes condition nodes rejected by predicate
   * - removes empty groups
   * - flattens groups with single child
   *
   * @param tree SQL logical expression tree produced by parseSqlLogicalExpressionTree
   * @param isConditionAllowed predicate for condition nodes ({ type: 'condition', definition, expression })
   * @returns filtered tree or null when all nodes are removed
   */
  filterSqlLogicalExpressionTree(this: any, tree: any, isConditionAllowed: any = () => true): any {
    if (!tree || typeof tree !== 'object') {
      return null;
    }

    const conditionPredicate = typeof isConditionAllowed === 'function'
      ? isConditionAllowed
      : (() => true);

    return filterSqlLogicalExpressionNode(tree, conditionPredicate);
  },

  /**
   * Applies `isFilterAllowed`-like member filtering logic to SQL logical AST:
   * - recursively filters `and/or` groups
   * - removes conditions with excluded or unmapped members
   * - remaps condition member references according to provided mapping
   *
   * @param tree SQL logical expression tree produced by parseSqlLogicalExpressionTree
   * @param options
   * @param options.normalizeDimensionPath member normalizer (e.g. removes view alias/join hints)
   * @param options.isExcludedMember predicate for excluded members
   * @param options.mapMember mapping from right member to left member
   * @param options.isMappedMemberAllowed predicate for mapped member in subquery context
   * @param options.hasAllowedDimensions same as in correlatedQuery flow
   * @returns filtered/remapped tree or null
   */
  filterSqlLogicalExpressionTreeByMemberMapping(this: any, tree: any, options: any = {}): any {
    if (!tree || typeof tree !== 'object') {
      return null;
    }

    const normalizeDimensionPath = typeof options.normalizeDimensionPath === 'function'
      ? options.normalizeDimensionPath
      : ((member) => member);
    const isExcludedMember = typeof options.isExcludedMember === 'function'
      ? options.isExcludedMember
      : (() => false);
    const mapMember = typeof options.mapMember === 'function'
      ? options.mapMember
      : ((member) => member);
    const isMappedMemberAllowed = typeof options.isMappedMemberAllowed === 'function'
      ? options.isMappedMemberAllowed
      : (() => true);
    const hasAllowedDimensions = !!options.hasAllowedDimensions;

    const isAstNodeAllowed = (node: any) => {
      if (!node || typeof node !== 'object') {
        return null;
      }

      if (isSqlLogicalGroupNode(node)) {
        const allowedValues = node.values
          .map((childNode) => isAstNodeAllowed(childNode))
          .filter(Boolean);

        return allowedValues.length
          ? { ...node, values: allowedValues }
          : null;
      }

      const definition = typeof node.definition === 'string'
        ? node.definition.trim()
        : (typeof node.sql === 'string' ? node.sql.trim() : '');

      if (!definition) {
        return null;
      }

      const references = extractSqlTemplateReferences(definition);
      if (!references.length) {
        return null;
      }

      const remappedMembers = new Map();
      for (const reference of references) {
        const normalizedMember = normalizeDimensionPath(reference);
        if (!normalizedMember) {
          return null;
        }

        if (isExcludedMember(normalizedMember)) {
          return null;
        }

        const mappedMember = mapMember(normalizedMember);
        if (!hasAllowedDimensions || !mappedMember || !isMappedMemberAllowed(mappedMember)) {
          return null;
        }

        remappedMembers.set(normalizedMember, mappedMember);
      }

      const remappedDefinition = replaceSqlTemplateReferences(
        definition,
        (reference) => remappedMembers.get(normalizeDimensionPath(reference)) || reference
      ).trim();

      return {
        ...node,
        type: 'condition',
        definition: remappedDefinition,
        expression: toSqlFunctionExpression(remappedDefinition, extractCubeParamsFromSql(remappedDefinition))
      };
    };

    return isAstNodeAllowed(tree);
  },

  /**
   * Serializes SQL logical expression tree back to SQL expression string.
   *
   * @param tree SQL logical expression tree
   * @returns serialized SQL expression
   */
  serializeSqlLogicalExpressionTree(this: any, tree: any): any {
    if (!tree || typeof tree !== 'object') {
      throw new UserError('SQL logical expression tree is required for serialization');
    }

    const sqlExpression = serializeSqlLogicalExpressionNode(tree).trim();
    if (!sqlExpression) {
      throw new UserError('SQL logical expression tree cannot be serialized to empty SQL');
    }

    return sqlExpression;
  },

  queryContextProxyFromQuery(this: any, measures: any, dimensions: any, timeDimensions: any, segments: any, filters: any, options: any): any {
    const measureNames = (measures || []).map(m => m.measure);
    const dimensionNames = (dimensions || []).map(d => d.dimension);
    const timeDimensionNames = (timeDimensions || []).map(t => t.dimension);
    const segmentNames = (segments || []).map(s => s.segment);
    const filterNames = (filters || []).map(s => s.dimension);

    const queryOptions = options;

    return new Proxy({}, {
      get: (_target, name) => {
        if (name === '_objectWithResolvedProperties') {
          return true;
        }
        if (name === 'measures') {
          return measureNames;
        }
        if (name === 'dimensions') {
          return dimensionNames;
        }
        if (name === 'timeDimensions') {
          return timeDimensionNames;
        }
        if (name === 'filters') {
          return filterNames;
        }
        if (name === 'queryOptions') {
          return queryOptions;
        }
        if (name === 'members') {
          return measureNames
                  .concat(dimensionNames)
                  .concat(timeDimensionNames)
                  .concat(segmentNames)
              .filter((e) => !!e);
        }
        return undefined;
      }
    });
  },
};

/**
 * Installs the fork members on the BaseQuery class the same way class members are
 * defined: non-enumerable, writable, configurable.
 */
export function installBaseQueryExtensions(BaseQueryClass: any): void {
  BaseQuery = BaseQueryClass;
  for (const [name, value] of Object.entries(instanceMethods)) {
    Object.defineProperty(BaseQueryClass.prototype, name, { value, writable: true, configurable: true, enumerable: false });
  }
  for (const [name, value] of Object.entries(staticMethods)) {
    Object.defineProperty(BaseQueryClass, name, { value, writable: true, configurable: true, enumerable: false });
  }
}
