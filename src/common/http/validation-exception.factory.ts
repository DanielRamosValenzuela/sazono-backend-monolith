import type { ValidationError } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';

export const VALIDATION_FAILED_CODE = 'VALIDATION_FAILED';
export const VALIDATION_FAILED_MESSAGE = 'Revisa los datos ingresados.';

type Translator = readonly [RegExp, (captured: string) => string];

const DEFAULT_MESSAGES: Record<string, Translator[]> = {
  isString: [[/ must be a string$/, () => 'debe ser un texto']],
  isNotEmpty: [[/ should not be empty$/, () => 'no puede estar vacío']],
  isEmail: [[/ must be an email$/, () => 'debe ser un correo válido']],
  isInt: [[/ must be an integer number$/, () => 'debe ser un número entero']],
  isNumber: [
    [
      / must be a number conforming to the specified constraints$/,
      () => 'debe ser un número',
    ],
  ],
  isNumberString: [[/ must be a number string$/, () => 'debe ser un número']],
  isBoolean: [
    [/ must be a boolean value$/, () => 'debe ser verdadero o falso'],
  ],
  isUuid: [[/ must be a UUID$/, () => 'no es un identificador válido']],
  isDateString: [
    [
      / must be a valid ISO 8601 date string$/,
      () => 'debe ser una fecha válida',
    ],
  ],
  isUrl: [
    [/ must be a URL address$/, () => 'debe ser una dirección web válida'],
  ],
  isArray: [[/ must be an array$/, () => 'debe ser una lista']],
  isObject: [[/ must be an object$/, () => 'no tiene un formato válido']],
  isIn: [
    [
      / must be one of the following values: (.+)$/,
      (values) => `debe ser uno de estos valores: ${values}`,
    ],
  ],
  isEnum: [
    [
      / must be one of the following values: (.+)$/,
      (values) => `debe ser uno de estos valores: ${values}`,
    ],
  ],
  matches: [
    [/ must match .* regular expression$/, () => 'no tiene un formato válido'],
  ],
  minLength: [
    [
      / must be longer than or equal to (\d+) characters$/,
      (min) => `debe tener al menos ${min} caracteres`,
    ],
  ],
  maxLength: [
    [
      / must be shorter than or equal to (\d+) characters$/,
      (max) => `debe tener como máximo ${max} caracteres`,
    ],
  ],
  isLength: [
    [
      / must be longer than or equal to (\d+) characters$/,
      (min) => `debe tener al menos ${min} caracteres`,
    ],
    [
      / must be shorter than or equal to (\d+) characters$/,
      (max) => `debe tener como máximo ${max} caracteres`,
    ],
  ],
  min: [
    [
      / must not be less than (-?[\d.]+)$/,
      (min) => `no puede ser menor que ${min}`,
    ],
  ],
  max: [
    [
      / must not be greater than (-?[\d.]+)$/,
      (max) => `no puede ser mayor que ${max}`,
    ],
  ],
  arrayMinSize: [
    [
      / must contain at least (\d+) elements$/,
      (min) => `debe tener al menos ${min} elementos`,
    ],
  ],
  arrayMaxSize: [
    [
      / must contain no more than (\d+) elements$/,
      (max) => `debe tener como máximo ${max} elementos`,
    ],
  ],
  arrayUnique: [
    [/^All .* elements must be unique$/, () => 'no admite elementos repetidos'],
  ],
  nestedValidation: [
    [
      /^nested property .* must be either object or array$/,
      () => 'no tiene un formato válido',
    ],
  ],
  whitelistValidation: [
    [/^property .* should not exist$/, () => 'no es un campo permitido'],
  ],
};

type FieldIssue = {
  field: string;
  constraints: string[];
  messages: string[];
};

function localizeMessage(field: string, constraint: string, message: string) {
  for (const [pattern, translate] of DEFAULT_MESSAGES[constraint] ?? []) {
    const match = pattern.exec(message);

    if (match) {
      return `${field}: ${translate(match[1] ?? '')}`;
    }
  }

  return message;
}

function collectIssues(errors: ValidationError[], parent = ''): FieldIssue[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const constraints = Object.entries(error.constraints ?? {});
    const own: FieldIssue[] = constraints.length
      ? [
          {
            field,
            constraints: constraints.map(([name]) => name),
            messages: constraints.map(([name, message]) =>
              localizeMessage(field, name, message),
            ),
          },
        ]
      : [];

    return [...own, ...collectIssues(error.children ?? [], field)];
  });
}

export function validationExceptionFactory(errors: ValidationError[]) {
  const issues = collectIssues(errors);
  const messages = issues.flatMap((issue) => issue.messages);

  return new BadRequestException({
    statusCode: 400,
    code: VALIDATION_FAILED_CODE,
    error: 'Bad Request',
    message: messages.length ? messages : [VALIDATION_FAILED_MESSAGE],
    fields: issues.map(({ field, constraints }) => ({ field, constraints })),
  });
}
