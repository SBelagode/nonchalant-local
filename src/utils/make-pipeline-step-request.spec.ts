/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("ai");
jest.mock("./validate-uuid");
jest.mock("./get-image");
jest.mock("./get-humor-flavor-steps");
jest.mock("./get-humor-flavor-step-type");
jest.mock("./get-llm-model");
jest.mock("./get-llm-provider");
jest.mock("./get-llm-input-type");
jest.mock("./get-llm-output-type");
jest.mock("./insert-llm-model-response");
jest.mock("./update-image");
jest.mock("./get-terms");
jest.mock("./get-caption-examples");
jest.mock("./get-community-contexts");
jest.mock("./get-sidechat-posts");
jest.mock("./get-user");

jest.mock("@ai-sdk/openai", () => ({
	createOpenAI: jest.fn(() => jest.fn(() => "mocked-openai-model")),
}));

jest.mock("@ai-sdk/xai", () => ({
	createXai: jest.fn(() => jest.fn(() => "mocked-xai-model")),
}));

jest.mock("@ai-sdk/google", () => ({
	createGoogleGenerativeAI: jest.fn(() => jest.fn(() => "mocked-google-model")),
}));

import { generateObject } from "ai";
import { getAllCaptionExamplesText, getRandomCaptionExamplesText } from "./get-caption-examples";
import {
	getAllCommunityContextsTextForContext,
	getRandomCommunityContextsText,
} from "./get-community-contexts";
import { getHumorFlavorStepTypeById } from "./get-humor-flavor-step-type";
import { getHumorFlavorStepById } from "./get-humor-flavor-steps";
import { getImageForContext } from "./get-image";
import { getLlmInputType } from "./get-llm-input-type";
import { getLlmModel } from "./get-llm-model";
import { getLlmOutputType } from "./get-llm-output-type";
import { getLlmProvider } from "./get-llm-provider";
import {
	getSidechatPostsFromLastDaysText,
	getSidechatPostsFromLastHoursText,
} from "./get-sidechat-posts";
import { getAllTermsText, getRandomTermsText } from "./get-terms";
import { getUserByJwt } from "./get-user";
import { insertLlmModelResponseForContext } from "./insert-llm-model-response";
import { makePipelineStepRequest } from "./make-pipeline-step-request";
import { validateUuid } from "./validate-uuid";

describe("makePipelineStepRequest", () => {
	const mockJwt = "mock-jwt-token";
	const mockHumorFlavorId = 1;
	const mockHumorFlavorStepId = 1;
	const mockImageId = "123e4567-e89b-12d3-a456-426614174000";
	const mockCaptionRequestId = 1;
	const mockLlmPromptChainId = 1;
	const mockPreviousStepOutputs = ["previous output 1", "previous output 2"];

	const mockImage = {
		id: mockImageId,
		url: "https://example.com/image.jpg",
		celebrity_recognition: null,
		image_description: null,
		additional_context: null,
	};

	const mockHumorFlavorStep = {
		humor_flavor_step_type_id: 1,
		llm_model_id: 1,
		llm_system_prompt: "You are a helpful assistant.",
		llm_user_prompt: "Analyze this image.",
		llm_temperature: 0.7,
		llm_input_type_id: 1,
		llm_output_type_id: 1,
	};

	const mockHumorFlavorStepType = {
		slug: "generic-step",
	};

	const mockLlmModel = {
		llm_provider_id: 1,
		provider_model_id: "gpt-4",
	};

	const mockLlmProvider = {
		name: "OpenAI",
	};

	const mockLlmInputType = {
		slug: "image-and-text",
	};

	beforeEach(() => {
		mockImage.additional_context = null;
		mockHumorFlavorStep.llm_system_prompt = "You are a helpful assistant.";
		mockHumorFlavorStep.llm_user_prompt = "Analyze this image.";
		(validateUuid as any).mockClear?.();
		(getImageForContext as any).mockClear?.();
		(generateObject as any).mockClear?.();
		(getLlmOutputType as any).mockClear?.();
		(getHumorFlavorStepById as any).mockClear?.();
		(getHumorFlavorStepTypeById as any).mockClear?.();
		(getLlmModel as any).mockClear?.();
		(getLlmProvider as any).mockClear?.();
		(getLlmInputType as any).mockClear?.();
		(getRandomTermsText as any).mockClear?.();
		(getAllTermsText as any).mockClear?.();
		(getRandomCaptionExamplesText as any).mockClear?.();
		(getAllCaptionExamplesText as any).mockClear?.();
		(getRandomCommunityContextsText as any).mockClear?.();
		(getAllCommunityContextsTextForContext as any).mockClear?.();
		(getSidechatPostsFromLastHoursText as any).mockClear?.();
		(getSidechatPostsFromLastDaysText as any).mockClear?.();
		(insertLlmModelResponseForContext as any).mockClear?.();
		(getUserByJwt as any).mockClear?.();
		(validateUuid as any).mockResolvedValue(mockImageId);
		(getImageForContext as any).mockResolvedValue(mockImage);
		(getHumorFlavorStepById as any).mockResolvedValue(mockHumorFlavorStep);
		(getHumorFlavorStepTypeById as any).mockResolvedValue(mockHumorFlavorStepType);
		(getLlmModel as any).mockResolvedValue(mockLlmModel);
		(getLlmProvider as any).mockResolvedValue(mockLlmProvider);
		(getLlmInputType as any).mockResolvedValue(mockLlmInputType);
		(getRandomTermsText as any).mockResolvedValue("Term: sample");
		(getAllTermsText as any).mockResolvedValue("Term: all");
		(getRandomCaptionExamplesText as any).mockResolvedValue("Caption: sample");
		(getAllCaptionExamplesText as any).mockResolvedValue("Caption: all");
		(getRandomCommunityContextsText as any).mockResolvedValue("Context: sample");
		(getAllCommunityContextsTextForContext as any).mockResolvedValue("Context: all");
		(getSidechatPostsFromLastHoursText as any).mockResolvedValue("Sidechat: recent");
		(getSidechatPostsFromLastDaysText as any).mockResolvedValue("Sidechat: days");
		(getLlmOutputType as any).mockResolvedValue({
			slug: "string",
		});
		(insertLlmModelResponseForContext as any).mockResolvedValue(undefined);
		(getUserByJwt as any).mockResolvedValue({ id: "user-1" });
	});

	describe("Image additional context substitution", () => {
		beforeEach(() => {
			(generateObject as any).mockResolvedValue({
				object: { result: "caption" },
			});
		});

		it("replaces placeholder with image additional context when available", async () => {
			mockImage.additional_context = "The cat sits on a windowsill.";
			mockHumorFlavorStep.llm_user_prompt = "Context: ${imageAdditionalContext}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe("Context: The cat sits on a windowsill.");
		});

		it("falls back to default text when additional context is missing", async () => {
			mockImage.additional_context = null;
			mockHumorFlavorStep.llm_user_prompt = "Context: ${imageAdditionalContext}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe("Context: No additional context available.");
		});
	});

	describe("All community contexts substitution", () => {
		beforeEach(() => {
			(generateObject as any).mockResolvedValue({
				object: { result: "caption" },
			});
		});

		it("replaces allCommunityContexts with all community contexts text", async () => {
			mockHumorFlavorStep.llm_user_prompt = "Contexts:\n${allCommunityContexts}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe("Contexts:\nContext: all");
		});
	});

	describe("All terms substitution", () => {
		beforeEach(() => {
			(generateObject as any).mockResolvedValue({
				object: { result: "caption" },
			});
		});

		it("replaces allTerms with all terms text", async () => {
			mockHumorFlavorStep.llm_user_prompt = "Terms:\n${allTerms}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe("Terms:\nTerm: all");
		});
	});

	describe("Topics substitution", () => {
		beforeEach(() => {
			(generateObject as any).mockResolvedValue({
				object: { result: "caption" },
			});
		});

		it("replaces topics with the provided topic list", async () => {
			mockHumorFlavorStep.llm_user_prompt = "Topics:\n${topics}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
				["Hamilton elevators", "Butler Library"],
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe("Topics:\n- Hamilton elevators\n- Butler Library");
		});

		it("uses fallback text when no topics are provided", async () => {
			mockHumorFlavorStep.llm_user_prompt = "Topics:\n${topics}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe("Topics:\nNo topics provided.");
		});
	});

	describe("All caption examples substitution", () => {
		beforeEach(() => {
			(generateObject as any).mockResolvedValue({
				object: { result: "caption" },
			});
		});

		it("replaces allCaptionExamples with all caption examples text", async () => {
			mockHumorFlavorStep.llm_user_prompt = "Captions:\n${allCaptionExamples}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe("Captions:\nCaption: all");
		});
	});

	describe("RandomizeLines block substitution", () => {
		beforeEach(() => {
			(getLlmOutputType as any).mockResolvedValue({
				slug: "string",
			});
		});

		it("randomizes the order of lines inside the block", async () => {
			mockHumorFlavorStep.llm_user_prompt =
				"Topics:\n${startRandomizeLines}\nHamilton elevators\nwaitlists\nDodge\nButler\n" +
				"John Jay\nCore Curriculum\n${endRandomizeLines}";

			const mockStringResult = "caption";
			(generateObject as any).mockResolvedValue({
				object: { result: mockStringResult },
			});

			const mathRandomSpy = jest.spyOn(Math, "random").mockReturnValue(0);

			try {
				await makePipelineStepRequest(
					mockJwt,
					mockHumorFlavorId,
					mockHumorFlavorStepId,
					mockImageId,
					mockCaptionRequestId,
					mockLlmPromptChainId,
					mockPreviousStepOutputs,
				);
			} finally {
				mathRandomSpy.mockRestore();
			}

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe(
				[
					"Topics:",
					"waitlists",
					"Dodge",
					"Butler",
					"John Jay",
					"Core Curriculum",
					"Hamilton elevators",
				].join("\n"),
			);
		});

		it("should throw error when RandomizeLines block is empty", async () => {
			mockHumorFlavorStep.llm_user_prompt = "Roast ${startRandomizeLines}${endRandomizeLines}";

			await expect(
				makePipelineStepRequest(
					mockJwt,
					mockHumorFlavorId,
					mockHumorFlavorStepId,
					mockImageId,
					mockCaptionRequestId,
					mockLlmPromptChainId,
					mockPreviousStepOutputs,
				),
			).rejects.toThrow("No lines found in randomize lines block");
		});
	});

	describe("Sidechat timeframe substitution", () => {
		beforeEach(() => {
			(generateObject as any).mockResolvedValue({
				object: { result: "caption" },
			});
		});

		it("replaces sidechat timeframe variables with filtered sidechat posts text", async () => {
			(getSidechatPostsFromLastHoursText as any)
				.mockResolvedValueOnce("Sidechat: 6h")
				.mockResolvedValueOnce("Sidechat: 24h");
			(getSidechatPostsFromLastDaysText as any)
				.mockResolvedValueOnce("Sidechat: 7d")
				.mockResolvedValueOnce("Sidechat: 30d");

			mockHumorFlavorStep.llm_user_prompt =
				"Last 6h:\n${sidechatFromLast6Hours}\nLast 24h:\n${sidechatFromLast24Hours}\n" +
				"Last 7d:\n${sidechatFromLast7Days}\nLast 30d:\n${sidechatFromLast30Days}";

			await makePipelineStepRequest(
				mockJwt,
				mockHumorFlavorId,
				mockHumorFlavorStepId,
				mockImageId,
				mockCaptionRequestId,
				mockLlmPromptChainId,
				mockPreviousStepOutputs,
			);

			const generateObjectCall = (generateObject as any).mock.calls[0][0];
			const promptText = generateObjectCall.messages[0].content[0].text;

			expect(promptText).toBe(
				"Last 6h:\nSidechat: 6h\nLast 24h:\nSidechat: 24h\nLast 7d:\nSidechat: 7d\nLast 30d:\nSidechat: 30d",
			);
			expect(getSidechatPostsFromLastHoursText).toHaveBeenNthCalledWith(1, 6);
			expect(getSidechatPostsFromLastHoursText).toHaveBeenNthCalledWith(2, 24);
			expect(getSidechatPostsFromLastDaysText).toHaveBeenNthCalledWith(1, 7);
			expect(getSidechatPostsFromLastDaysText).toHaveBeenNthCalledWith(2, 30);
		});
	});
});
