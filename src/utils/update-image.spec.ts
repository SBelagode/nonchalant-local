import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createClient } from "@supabase/supabase-js";

type UpdateResult = {
	error: { message: string; details?: string; hint?: string; code?: string } | null;
};

const mockFrom = jest.fn(() => mockChain);
const mockUpdate = jest.fn(() => mockChain);
const mockEq = jest.fn<() => Promise<UpdateResult>>(async () => ({ error: null }));

const mockGetImage = jest.fn();
const mockEmbedText = jest.fn();
const mockGetUserByJwt = jest.fn();

const mockChain = {
	update: mockUpdate,
	eq: mockEq,
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({
		from: mockFrom,
	})),
}));

jest.mock("~/utils/get-image", () => ({
	getImage: (...args: unknown[]) => mockGetImage(...args),
}));

jest.mock("~/utils/embeddings", () => ({
	embedText: (...args: unknown[]) => mockEmbedText(...args),
}));

jest.mock("~/utils/get-user", () => ({
	getUserByJwt: (...args: unknown[]) => mockGetUserByJwt(...args),
}));

import {
	updateCelebrityRecognitionOnImage,
	updateEmbeddingsOnImage,
	updateImageDescriptionOnImage,
} from "./update-image";

describe("updateCelebrityRecognitionOnImage", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockUpdate.mockReturnValue(mockChain);
		mockEq.mockResolvedValue({ error: null });
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });
	});

	it("updates celebrity recognition on the image row", async () => {
		const jwt = "fake-jwt-token";
		const imageId = "img456";
		const celebrityRecognition = "Brad Pitt";

		await updateCelebrityRecognitionOnImage(jwt, imageId, celebrityRecognition);

		expect(createClient).toHaveBeenCalledWith(
			process.env.SUPABASE_URL,
			process.env.SUPABASE_ANON_KEY,
			{
				global: {
					headers: {
						Authorization: `Bearer ${jwt}`,
					},
				},
			},
		);
		expect(mockFrom).toHaveBeenCalledWith("images");
		expect(mockUpdate).toHaveBeenCalledWith({
			celebrity_recognition: celebrityRecognition,
			modified_by_user_id: "user-1",
		});
		expect(mockEq).toHaveBeenCalledWith("id", imageId);
	});

	it("throws when the update query returns an error", async () => {
		mockEq.mockResolvedValueOnce({ error: { message: "Update failed" } });

		await expect(updateCelebrityRecognitionOnImage("jwt", "img123", "test")).rejects.toMatchObject({
			message: "Update failed",
		});
	});
});

describe("updateImageDescriptionOnImage", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockUpdate.mockReturnValue(mockChain);
		mockEq.mockResolvedValue({ error: null });
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });
	});

	it("updates image description on the image row", async () => {
		const jwt = "fake-jwt-token";
		const imageId = "img456";
		const imageDescription = "A beautiful sunset";

		await updateImageDescriptionOnImage(jwt, imageId, imageDescription);

		expect(mockFrom).toHaveBeenCalledWith("images");
		expect(mockUpdate).toHaveBeenCalledWith({
			image_description: imageDescription,
			modified_by_user_id: "user-1",
		});
		expect(mockEq).toHaveBeenCalledWith("id", imageId);
	});

	it("throws when the update query returns an error", async () => {
		mockEq.mockResolvedValueOnce({ error: { message: "Update failed" } });

		await expect(updateImageDescriptionOnImage("jwt", "img123", "test")).rejects.toMatchObject({
			message: "Update failed",
		});
	});
});

describe("updateEmbeddingsOnImage", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockUpdate.mockReturnValue(mockChain);
		mockEq.mockResolvedValue({ error: null });
		mockGetImage.mockResolvedValue({ image_description: "A cat in a hat" });
		mockEmbedText.mockResolvedValue([0.5, 0.6, 0.7]);
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });
	});

	it("generates and stores embeddings when image_description is present", async () => {
		await updateEmbeddingsOnImage("jwt-token", "img-1");

		expect(mockGetImage).toHaveBeenCalledWith("img-1", "jwt-token");
		expect(mockEmbedText).toHaveBeenCalledWith("A cat in a hat");
		expect(mockUpdate).toHaveBeenCalledWith({
			embedding: [0.5, 0.6, 0.7],
			modified_by_user_id: "user-1",
		});
		expect(mockEq).toHaveBeenCalledWith("id", "img-1");
	});

	it("throws when image_description is missing", async () => {
		mockGetImage.mockResolvedValueOnce({ image_description: null });

		await expect(updateEmbeddingsOnImage("jwt-token", "img-2")).rejects.toThrow(
			"image_description is required to generate embeddings",
		);
	});

	it("throws when embedding update query returns an error", async () => {
		mockEq.mockResolvedValueOnce({ error: { message: "Update failed" } });

		await expect(updateEmbeddingsOnImage("jwt-token", "img-3")).rejects.toMatchObject({
			message: "Update failed",
		});
	});
});
